"""骨架線：greenfield 專案從空的 tests/ 起跑，scaffold → run → catalog → audit → 衛生閘 → overview 一路長出完整資產。

假專案裡的測試真的開瀏覽器：本檔在暫存目錄起一個本機 HTTP 服務（前端頁＋後端 API＋SQLite），
QA 該做的「從 repo 推回環境值、填進骨架」在這裡用改寫 targets/localhost.toml 與 qa-webwright.json 模擬。
"""
import base64
import importlib.util
import json
import re
import sqlite3
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from conftest import BASH, INSTALLER, SKILL, TEMPLATES, _env, needs_bash

HAS_PW = importlib.util.find_spec("pytest_playwright") is not None


def _token(sub, email):
    seg = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode("utf-8")).decode("ascii").rstrip("=")  # noqa: E731
    return "%s.%s.sig" % (seg({"alg": "none"}), seg({"sub": sub, "email": email}))


PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>orders</title></head><body>
<h1 id="title">Orders</h1><input id="item" value=""><button id="save">Save order</button><p id="result"></p>
<script>
document.getElementById('save').onclick = async () => {
  const r = await fetch(window.API + '/api/orders', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({item: document.getElementById('item').value})});
  const j = await r.json();
  document.getElementById('result').textContent = j.data.owner + ':' + j.data.item;
};
</script></body></html>"""


def _server(dbfile):
    con = sqlite3.connect(str(dbfile), check_same_thread=False)
    con.execute("CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, item TEXT, owner TEXT)")
    con.commit()
    lock = threading.Lock()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _cors(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            body = PAGE.replace("window.API", "'http://127.0.0.1:%d'" % self.server.server_port).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(n) or b"{}")
            auth = self.headers.get("Authorization", "")
            if not auth.startswith("Bearer "):
                out = {"code": "4010", "message": "no token"}
            else:
                raw = auth[7:].split(".")[1]
                owner = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))["sub"]
                with lock:
                    cur = con.execute("INSERT INTO orders (item, owner) VALUES (?, ?)", (data.get("item", ""), owner))
                    con.commit()
                out = {"code": "0000", "data": {"id": cur.lastrowid, "owner": owner, "item": data.get("item", "")}}
            payload = json.dumps(out).encode("utf-8")
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, con


FAKE_TESTS = '''import time

from helpers import db, env, identity
from helpers.api import assert_business_ok
from helpers.i18n import t as i18n_t

from .page import OrdersPage


def test_save_order_shows_owner_and_persists(authed_page, base_url, api):
    item = "%sitem-%d" % (env.SEED_PREFIX, int(time.time() * 1000))
    page = OrdersPage(authed_page, base_url).goto()
    page.save(item, i18n_t("orders.save"))
    resp = assert_business_ok(api.wait_for(authed_page, "/api/orders"), what="save order")
    data = resp["json"]["data"]
    assert data["owner"] == identity.current_user_id()
    authed_page.wait_for_function("document.getElementById('result').textContent.length > 0")
    assert authed_page.locator("#result").inner_text() == "%s:%s" % (identity.current_user_id(), item)
    if env.db_readback("orders row owner/item"):
        assert db.rows("SELECT owner, item FROM orders WHERE id = ?", (data["id"],)) == [(data["owner"], item)]


def test_api_context_carries_identity(api_context):
    resp = assert_business_ok(api_context.post("/api/orders", data={"item": "%sapi" % env.SEED_PREFIX}))
    assert resp["json"]["data"]["owner"] == identity.current_user_id()
'''

FAKE_PAGE = '''"""orders 的 Page Object。"""


class OrdersPage(object):
    PATH = "/orders"

    def __init__(self, page, base_url):
        self.page = page
        self.base_url = base_url.rstrip("/")

    def goto(self):
        self.page.goto(self.base_url + self.PATH)
        return self

    def save(self, item, label):
        self.page.locator("#item").fill(item)
        self.page.get_by_role("button", name=label).click()
'''


def _fill_env(project, port, i18n_dir):
    """模擬 QA 從 repo 推回環境值、填進骨架（targets／參數檔）。"""
    toml = project.read("targets/localhost.toml")
    toml = toml.replace('web_base_url = "http://localhost:5173"', 'web_base_url = "http://127.0.0.1:%d"' % port)
    toml = toml.replace('api_base_url = "http://localhost:8080"', 'api_base_url = "http://127.0.0.1:%d"' % port)
    toml = toml.replace('inject = "none"', 'inject = "header"').replace("db_access = false", "db_access = true")
    project.write("targets/localhost.toml", toml)
    cfg = json.loads(project.read("qa-webwright.json"))
    cfg["db"] = {"connector": "sqlite:app.sqlite"}
    cfg["api"] = {"ok_code": "0000", "code_field": "code"}
    cfg.setdefault("i18n", {}).update({"key_dirs": [{"path_regex": ".*", "dirs": [str(i18n_dir)]}], "key_locale": "en-US"})
    project.write("qa-webwright.json", json.dumps(cfg, ensure_ascii=False, indent=1))
    i18n_dir.mkdir()
    (i18n_dir / "en-US.json").write_text(json.dumps({"orders": {"save": "Save order"}}), encoding="utf-8")


EXPECTED_SKELETON = ("pytest.ini", "conftest.py", "README.md", "qa-webwright.json", "targets/localhost.toml",
                     "helpers/__init__.py", "helpers/env.py", "helpers/identity.py", "helpers/db.py", "helpers/api.py",
                     "helpers/i18n.py", "helpers/console_gate.py", "orders/COVERAGE.md", "orders/__init__.py",
                     "orders/page.py")
KNOWLEDGE = ("PROJECT.md", "CHANGELOG.md", "environment.md", "test-pitfalls.md", "ui-operation-rules.md",
             "test-design-knowledge.md")


@needs_bash
def test_greenfield_scaffold_builds_skeleton(project):
    r = project.flow("bootstrap")
    assert "ACTION-REQUIRED: init-knowledge" in r.stdout, r.stdout
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0, r.stdout + r.stderr
    for rel in EXPECTED_SKELETON:
        assert (project.e2e / rel).is_file(), rel
    kdir = project.root / "tests" / "Project_Detail"
    for name in KNOWLEDGE:
        assert (kdir / name).is_file(), name
    assert "ACTION-REQUIRED: fill-env" in r.stdout
    conf = project.read("conftest.py")
    # 骨架 fixtures 在前、qa-webwright 掛點原樣接在後（snippet 內容逐字相同）
    for fx in ("def base_url", "def browser_context_args", "def authed_page", "def api(", "def api_context",
               "def console_gate"):
        assert fx in conf, fx
    snippet = (TEMPLATES / "conftest_snippet.py").read_text(encoding="utf-8")
    assert conf.endswith(snippet)
    ini = project.read("pytest.ini")
    for m in ("P0:", "P1:", "P2:", "needs_db:", "requires_capability:", "expect_console_errors:"):
        assert m in ini, m
    assert re.search(r"^python_files = test_\*\.py$", ini, re.M)
    assert "class OrdersPage" in project.read("orders/page.py")
    assert "from .page import OrdersPage" in project.read("orders/__init__.py")
    # 交付格式：建出來的檔一律 LF
    for rel in EXPECTED_SKELETON:
        assert b"\r\n" not in (project.e2e / rel).read_bytes(), rel
    # 骨架本身就要過衛生閘（helpers 被當成共用層掃）
    for tool, args in (("hardcode_check.py", ["all"]), ("i18n_locator_check.py", ["all"]), ("skip_audit.py", ["all"])):
        t = project.tool(tool, *args)
        assert t.returncode == 0, (tool, t.stdout + t.stderr)
    # 只有骨架、還沒有測試時 pytest 也收得起來（conftest 的 helpers import 不炸）
    t = project.pytest("--co")
    assert "error" not in (t.stdout + t.stderr).lower(), t.stdout + t.stderr


@needs_bash
def test_scaffold_is_idempotent_and_never_overwrites(project):
    assert project.flow("scaffold", "orders", "pytest").returncode == 0
    project.write("README.md", "# 專案自己改過的 README\n")
    project.write("helpers/env.py", project.read("helpers/env.py") + "\n# 專案改過\n")
    kdir = project.root / "tests" / "Project_Detail"
    (kdir / "environment.md").write_text("# 已填\n", encoding="utf-8")
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0, r.stdout + r.stderr
    assert project.read("README.md") == "# 專案自己改過的 README\n"
    assert project.read("helpers/env.py").endswith("# 專案改過\n")
    assert (kdir / "environment.md").read_text(encoding="utf-8") == "# 已填\n"
    assert not re.search(r"^\[scaffold\] 已建立", r.stdout, re.M), r.stdout
    assert "已有" in r.stdout and "專案自有知識層" in r.stdout


@needs_bash
def test_existing_pytest_ini_only_hinted(project):
    project.write("pytest.ini", "[pytest]\nmarkers =\n    P0: x\n")
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0
    assert project.read("pytest.ini") == "[pytest]\nmarkers =\n    P0: x\n"
    assert "沒註冊 markers" in r.stdout and "needs_db" in r.stdout and "python_files" in r.stdout


@needs_bash
def test_root_pytest_config_not_shadowed(project):
    project.root.mkdir(parents=True)
    (project.root / "pyproject.toml").write_text("[tool.pytest.ini_options]\nmarkers = []\n", encoding="utf-8")
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0
    assert not (project.e2e / "pytest.ini").exists()
    assert "pyproject.toml" in r.stdout


@needs_bash
def test_smoke_levels_markers_added(project):
    kdir = project.root / "tests" / "Project_Detail"
    kdir.mkdir(parents=True)
    (kdir / "SMOKE.json").write_text(json.dumps({"levels": {"core": "core and not slow", "all": ""}}), encoding="utf-8")
    assert project.flow("scaffold", "orders", "pytest").returncode == 0
    ini = project.read("pytest.ini")
    assert "    core:" in ini and "    slow:" in ini


@needs_bash
def test_project_own_knowledge_layer_untouched(project):
    kdir = project.root / "tests" / "Project_Detail"
    kdir.mkdir(parents=True)
    (kdir / "PROJECT.md").write_text("# 專案自己的\n", encoding="utf-8")
    r = project.flow("init-knowledge")
    assert r.returncode == 0, r.stderr
    assert sorted(p.name for p in kdir.iterdir()) == ["PROJECT.md"]
    assert (kdir / "PROJECT.md").read_text(encoding="utf-8") == "# 專案自己的\n"


@needs_bash
def test_init_knowledge_alone(project):
    project.root.mkdir(parents=True)
    r = project.flow("init-knowledge")
    assert r.returncode == 0, r.stderr
    kdir = project.root / "tests" / "Project_Detail"
    for name in KNOWLEDGE:
        assert (kdir / name).is_file(), name
    assert not project.e2e.exists()      # 只建知識層
    assert "由 qa-flow.sh 骨架建立" in (kdir / "CHANGELOG.md").read_text(encoding="utf-8")


def test_conftest_templates_have_no_duplicate_top_level_names():
    # scaffold 把 conftest.example.py 與 conftest_snippet.py 串成一份：同名的頂層函式（pytest hook、fixture）
    # 後段會蓋掉前段，前段的掛點靜默失效
    import ast
    from conftest import TEMPLATES
    names = []
    for f in ("conftest.example.py", "conftest_snippet.py"):
        tree = ast.parse((TEMPLATES / f).read_text(encoding="utf-8"))
        names += [n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]
    dup = sorted({n for n in names if names.count(n) > 1})
    assert not dup, dup


@needs_bash
def test_project_own_helpers_get_snippet_only_conftest(project):
    project.write("helpers/env.py", "# 專案自己的 env helper\n")
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0
    assert project.read("helpers/env.py") == "# 專案自己的 env helper\n"
    conf = project.read("conftest.py")
    assert "qa-webwright 掛點" in conf and "def authed_page" not in conf
    assert "只放 qa-webwright 掛點" in r.stdout


@needs_bash
def test_feature_folder_with_existing_tests_gets_no_init(project):
    project.write("orders/test_old.py", "def test_old():\n    assert True\n")
    assert project.flow("scaffold", "orders", "pytest").returncode == 0
    assert not (project.e2e / "orders" / "__init__.py").exists()
    assert not (project.e2e / "orders" / "page.py").exists()


@needs_bash
def test_feature_named_like_stdlib_module_gets_no_init(project):
    r = project.flow("scaffold", "json", "pytest")
    assert r.returncode == 0
    assert (project.e2e / "json" / "COVERAGE.md").exists()
    assert not (project.e2e / "json" / "__init__.py").exists()
    assert "同名" in r.stdout


@needs_bash
@pytest.mark.skipif(not HAS_PW, reason="環境限制：本機沒有 pytest-playwright，無法實跑瀏覽器")
def test_full_flow_scaffold_run_catalog_audit_overview(project, tmp_path):
    """scaffold → QA 填環境 → 寫 page.py＋測試 → run（真瀏覽器）→ catalog → audit 0/0/0 → 衛生閘 → CATALOG → overview。"""
    assert project.flow("scaffold", "orders", "pytest").returncode == 0
    srv, con = _server(project.e2e / "app.sqlite")
    try:
        port = srv.server_port
        _fill_env(project, port, tmp_path / "i18n")
        project.write("orders/page.py", FAKE_PAGE)
        project.write("orders/test_orders.py", FAKE_TESTS)
        env = {"QA_TEST_TOKEN": _token("qa-user-7", "qa7@example.com"), "QA_I18N_DIR": str(tmp_path / "i18n"),
               "QA_BATCH": "w4-flow", "QA_CONSOLE_GATE": "fail"}
        r = project.flow("run", "orders", "orders/test_orders.py", env=env)
        assert r.returncode == 0, r.stdout + r.stderr
        assert "2 passed" in r.stdout, r.stdout
        assert "目標站台：localhost" in r.stdout
        # 資料真的寫進 DB、owner 來自 header 注入的 token（不是寫死的值）
        assert con.execute("SELECT owner FROM orders").fetchall() == [("qa-user-7",), ("qa-user-7",)]
        # 換一顆 token，測試照樣綠
        env2 = dict(env, QA_TEST_TOKEN=_token("someone-else", "x@example.com"), QA_BATCH="w4-flow-2")
        r = project.flow("run", "orders", "orders/test_orders.py", env=env2)
        assert r.returncode == 0, r.stdout + r.stderr
    finally:
        srv.shutdown()
        con.close()
    reports = list((project.e2e / "reports").glob("orders-*.xml"))
    assert reports, "沒有 junit 報告"
    batches = {b for b, _n, _f, _o in project.sqlite_rows()}
    assert {"w4-flow", "w4-flow-2"} <= batches
    for scen, fn in (("使用者按下儲存後，畫面顯示自己是建立者，資料庫也寫進同一筆",
                      "test_orders.py::test_save_order_shows_owner_and_persists"),
                     ("直打後端建立訂單也帶著當前測試身分", "test_orders.py::test_api_context_carries_identity")):
        r = project.flow("catalog", scen, fn, "完整", "orders")
        assert r.returncode == 0, r.stdout + r.stderr
    r = project.flow("audit")
    assert r.returncode == 0 and "drift 0/0/0" in r.stdout, r.stdout + r.stderr
    for tool, args in (("hardcode_check.py", ["all", "--baseline"]), ("i18n_locator_check.py", ["all"]),
                       ("skip_audit.py", ["all"]), ("i18n_key_check.py", ["all"])):
        t = project.tool(tool, *args)
        assert t.returncode == 0, (tool, t.stdout + t.stderr)
    cat = project.read("CATALOG.md")
    assert "`orders/`" in cat and "w4-flow-2" in cat
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    html = (project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8")
    assert "直打後端建立訂單也帶著當前測試身分" in html


@needs_bash
def test_qaflow_crlf_zero_and_help_lists_init_knowledge(project):
    from conftest import QAFLOW
    assert QAFLOW.read_bytes().count(b"\r\n") == 0
    r = project.flow("--help")
    assert "init-knowledge" in r.stdout


def test_templates_compile_and_lf():
    """出貨的範本（含不預設複製的 examples）都要能編譯、一律 LF。"""
    files = [p for p in TEMPLATES.rglob("*") if p.is_file() and "__pycache__" not in p.parts]
    assert len(files) >= 25
    for p in files:
        assert b"\r\n" not in p.read_bytes(), p
        if p.suffix == ".py":
            compile(p.read_text(encoding="utf-8"), str(p), "exec")


def test_installer_skeleton_digit_leading_feature_makes_valid_class(tmp_path):
    # feature 名稱可以數字開頭（2fa）；Page Object 類別名不能，補 Feature 前綴，產物要能編譯
    e2e = tmp_path / "ws" / "tests" / "e2e"
    e2e.mkdir(parents=True)
    r = subprocess.run([sys.executable, str(INSTALLER), "skeleton", str(e2e), "2fa"], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", env=_env())
    assert r.returncode == 0, r.stdout + r.stderr
    page = (e2e / "2fa" / "page.py").read_text(encoding="utf-8")
    assert "class Feature2faPage" in page, page
    compile(page, "page.py", "exec")
    for p in (e2e / "2fa").glob("*.py"):
        compile(p.read_text(encoding="utf-8"), str(p), "exec")


ECHO_TEST = '''
def test_echo(api_context):
    import json
    seen = json.loads(api_context.get("/echo").text())
    print("SEEN", json.dumps(seen))
'''


@needs_bash
@pytest.mark.skipif(not HAS_PW, reason="環境限制：本機沒有 pytest-playwright，無法實跑瀏覽器")
@pytest.mark.parametrize("inject", ["header", "cookie"])
def test_api_context_identity_follows_inject_mode(project, inject):
    # api_context 直打後端：header 模式帶身分 header；cookie 模式另帶同一個 cookie（只認 cookie 的後端才認得）
    assert project.flow("scaffold", "orders", "pytest").returncode == 0

    class Echo(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = json.dumps({"auth": self.headers.get("Authorization"), "cookie": self.headers.get("Cookie")})
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body.encode("utf-8"))

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Echo)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        toml = project.read("targets/localhost.toml")
        toml = toml.replace('api_base_url = "http://localhost:8080"', 'api_base_url = "http://127.0.0.1:%d"' % srv.server_port)
        project.write("targets/localhost.toml", toml.replace('inject = "none"', 'inject = "%s"' % inject))
        project.write("orders/test_echo.py", ECHO_TEST)
        r = project.pytest("orders/test_echo.py", "-s", env={"QA_TEST_TOKEN": "tok123"})
    finally:
        srv.shutdown()
    assert r.returncode == 0, r.stdout + r.stderr
    seen = json.loads(re.search(r"SEEN (\{.*\})", r.stdout).group(1))
    assert seen["auth"] == "Bearer tok123", seen
    if inject == "cookie":
        assert seen["cookie"] == "token=tok123", seen


@pytest.mark.parametrize("bad", ["a/../..", "../x", "..", "a..b", "a\\b", "/abs", "a.b", ".", "",
                                 "order-export", "_", "___"])   # - 不是合法的套件名；只有底線時類別名是空的
def test_installer_skeleton_rejects_path_feature_before_writing(tmp_path, bad):
    # 直接呼叫 install_tools.py（不經 qa-flow.sh 的 assert_safe_feature）也不能把檔案寫到 tests/e2e 外，且不合法時一個檔都不建
    e2e = tmp_path / "ws" / "tests" / "e2e"
    e2e.mkdir(parents=True)
    r = subprocess.run([sys.executable, str(INSTALLER), "skeleton", str(e2e), bad], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", env=_env())
    if bad == "":
        return   # 空字串＝不建 feature，走正常骨架
    assert r.returncode != 0 and "feature" in (r.stdout + r.stderr), r.stdout + r.stderr
    assert list(e2e.iterdir()) == [] and sorted(p.name for p in (tmp_path / "ws").iterdir()) == ["tests"]


@pytest.mark.parametrize("linked", ["orders", "helpers", "targets"])
def test_installer_skeleton_refuses_linked_dir_inside_e2e(tmp_path, linked):
    # feature 名稱合法，但 tests/e2e 底下的同名資料夾是連到外面的 symlink／junction：不得經由它寫出 tests/e2e
    import os
    e2e = tmp_path / "ws" / "tests" / "e2e"
    e2e.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    link = e2e / linked
    try:
        os.symlink(str(outside), str(link), target_is_directory=True)
    except (OSError, NotImplementedError):
        if not sys.platform.startswith("win"):
            pytest.skip("此平台無法建立目錄連結")
        import _winapi
        try:
            _winapi.CreateJunction(str(outside), str(link))
        except OSError:
            pytest.skip("此平台無法建立目錄連結")
    r = subprocess.run([sys.executable, str(INSTALLER), "skeleton", str(e2e), "orders"], capture_output=True,
                       text=True, encoding="utf-8", errors="replace", env=_env())
    assert r.returncode != 0 and "拒絕寫入" in (r.stdout + r.stderr), r.stdout + r.stderr
    assert list(outside.iterdir()) == []


def test_installer_write_new_never_overwrites_file_that_appears_after_check(tmp_path, monkeypatch):
    # 存在檢查之後才出現的檔（並行 scaffold 或使用者剛寫的）：獨占建立失敗就記為保留，不得覆寫
    spec = importlib.util.spec_from_file_location("install_tools_ut", str(INSTALLER))
    it = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(it)
    target = tmp_path / "e2e" / "README.md"
    target.parent.mkdir()
    target.write_text("使用者剛寫的內容", encoding="utf-8")
    monkeypatch.setattr(it.os.path, "lexists", lambda p: False)   # 模擬檢查當下還不存在
    created, kept = [], []
    assert it._write_new(str(target), "骨架", created, kept, str(tmp_path / "e2e")) is False
    assert target.read_text(encoding="utf-8") == "使用者剛寫的內容"
    assert kept == [str(target)] and created == []


def test_installer_write_new_removes_partial_file_when_write_fails(tmp_path, monkeypatch):
    # 寫到一半失敗（磁碟滿）：不得留下半截檔，否則重跑時被當成「已存在」而永遠不補
    import builtins
    import errno
    spec = importlib.util.spec_from_file_location("install_tools_ut2", str(INSTALLER))
    it = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(it)
    target = tmp_path / "e2e" / "README.md"
    real_open = builtins.open

    class _Half:
        def __init__(self, fh):
            self.fh = fh

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.fh.close()

        def write(self, data):
            self.fh.write(data[:5])
            self.fh.flush()
            raise OSError(errno.ENOSPC, "No space left on device")

    def fake_open(p, mode="r", *a, **kw):
        fh = real_open(p, mode, *a, **kw)
        return _Half(fh) if str(p) == str(target) and "x" in mode else fh

    monkeypatch.setattr(builtins, "open", fake_open)
    created, kept = [], []
    with pytest.raises(OSError):
        it._write_new(str(target), "骨架內容很長", created, kept, str(tmp_path / "e2e"))
    assert not target.exists() and created == [] and kept == []
    monkeypatch.setattr(builtins, "open", real_open)
    assert it._write_new(str(target), "骨架", created, kept, str(tmp_path / "e2e")) is True
    assert target.read_text(encoding="utf-8") == "骨架"


def test_installer_usage_lists_new_commands():
    r = subprocess.run([sys.executable, str(INSTALLER)], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", env=_env())
    assert r.returncode == 2
    assert "skeleton" in r.stdout and "knowledge" in r.stdout
    assert BASH is None or SKILL.exists()
