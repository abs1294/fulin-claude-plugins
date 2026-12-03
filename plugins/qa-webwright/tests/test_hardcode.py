"""hardcode_check（CLI 實跑，plugin 預設設定＋假專案）：各類命中、放行標籤、設定鍵、baseline 計數式。

判準正本的逐條案例在 test_hardcode_selftest.py（移植自來源專案的 selftest）；本檔驗「裝上去用預設值跑」
與每個設定鍵的開關都照宣稱運作。
"""
import json
import os
import re

import pytest


def counts(r):
    out = {}
    for m in re.finditer(r"^=== ([^\s（]+).*?：(\d+) 處", r.stdout, re.M):
        out[m.group(1)] = int(m.group(2))
    return out


def scan(p, body, rel="orders/test_x.py", *args):
    p.write(rel, body)
    return p.tool("hardcode_check.py", "all", *args)


def hc_config(p, **kw):
    cur = p.config()
    p.config(hardcode=dict(cur["hardcode"], **kw))


EVIDENCE = "src/app/OrderHandler.cs"


def evidence(p, n=10):
    path = p.root / EVIDENCE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join("// %d" % k for k in range(1, n + 1)) + "\n", encoding="utf-8")


def tag(cat="UPSTREAM", ev=EVIDENCE + ":3", why="該狀態只由上游推送產生，產品端沒有入口"):
    return "# SCAN-REVIEWED: safe[%s] — %s — 證據 %s" % (cat, why, ev)


# ---------------- 各類命中（預設設定）----------------

@pytest.mark.parametrize("label,body,blocking", [
    ("A", "ORDER_ID = 1133\n", True),
    ("B", "import pytest\n\ndef test_x():\n    pytest.skip('請先跑 seed_orders.sql 再執行')\n", True),
    ("B", "def test_x():\n    print('run seed/orders.sql first')\n", True),
    ("E", "def test_x(db):\n    db.execute(\"INSERT INTO orders (title) VALUES ('x')\")\n", True),
    ("E", "def test_x(db):\n    db.execute(\"UPDATE orders SET title = 'x' WHERE id = 1\")\n", True),
    ("E", "def test_x(db):\n    db.execute(\"\"\"UPDATE o SET o.title = 'x'\n        FROM dbo.orders o WHERE o.id = 1\"\"\")\n", True),
    # fail-closed：沒列在任何清單的表照樣是 E
    ("E", "def test_x(db):\n    db.execute(\"INSERT INTO invoices (t) VALUES (1)\")\n", True),
    ("E", "def test_x(db):\n    db.execute(\"MERGE INTO dbo.invoices AS t USING src ON 1=1 WHEN MATCHED THEN UPDATE SET a=1;\")\n", True),
    ("E'", "def test_x(db):\n    db.execute(\"INSERT INTO users (name) VALUES ('x')\")\n", True),
    ("F", "def test_x(page):\n    login(page, username=\"JDOE\")\n", True),
    ("F", "def test_x(api):\n    api.post('/o', json={'owner': 'alice@corp.example-mail.com'})\n", True),
    ("F'", "def test_x(order):\n    assert order.owner == \"JDOE\"\n", False),
    ("G", "from helpers import identity\n\ndef make_order(api, owner=None):\n    if owner is None:\n"
          "        owner = identity.current_user_code()\n    return api.post('/orders', json={\"owner\": owner})\n", False),
    ("H", "def test_x(db):\n    row = db.query(\"SELECT TOP 1 id FROM orders WHERE status = 'open'\")\n", True),
    ("H", "def test_x(db):\n    row = db.query(\"SELECT id FROM orders WHERE status = 'open' LIMIT 1\")\n", True),
    ("H", "def test_x(db):\n    row = db.query(\"SELECT MAX(id) FROM invoices WHERE status = 'open'\")\n", True),
    ("H", "def test_x(db):\n    rows = db.query(\"SELECT id FROM invoices WHERE status = 'open'\")\n    return rows[0]\n", True),
])
def test_each_class_hits(installed, label, body, blocking):
    r = scan(installed, body)
    c = counts(r)
    assert c.get(label) == 1, (label, c, r.stdout)
    assert r.returncode == (1 if blocking else 0), r.stdout


def test_shared_helper_borrow_is_H_prime_and_blocking(installed):
    r = scan(installed, "def pick(db):\n    return db.query(\"SELECT TOP 1 id FROM orders WHERE x = 'y'\")\n",
             "helpers/orders.py")
    assert counts(r).get("H'") == 1 and r.returncode == 1, r.stdout


def test_skeleton_and_dict_table_borrow_not_listed(installed):
    hc_config(installed, dict_tables=["order_types"])
    body = ("def test_x(db):\n    a = db.query(\"SELECT TOP 1 id FROM users WHERE x = 'y'\")\n"
            "    b = db.query(\"SELECT TOP 1 id FROM order_types WHERE x = 'y'\")\n")
    r = scan(installed, body)
    assert "H" not in counts(r) and r.returncode == 0, r.stdout


def test_sql_file_reference_counts_as_write(installed):
    installed.write("orders/seed.sql", "INSERT INTO orders (a) VALUES (1);\n")
    r = scan(installed, 'import subprocess\n\ndef test_x():\n    subprocess.run(["sqlcmd", "-i", "seed.sql"])\n')
    assert counts(r).get("E") == 1 and "seed.sql" in r.stdout, r.stdout


def test_helper_write_index_blocks_callers(installed):
    installed.write("helpers/seeding.py", "def seed_order(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n")
    r = scan(installed, "from helpers import seeding\n\ndef test_x(db):\n    seeding.seed_order(db)\n")
    c = counts(r)
    assert c.get("E''-B") == 1 and c.get("E") == 1 and r.returncode == 1, r.stdout


def test_helper_sql_file_next_to_helper_blocks_callers(installed):
    # helper 引用自己旁邊的 .sql（沒有 sqlcmd／-i 字樣）：索引依 helper 所在目錄解析，呼叫端照樣列 E''-B
    installed.write("helpers/seed.sql", "INSERT INTO orders (t) VALUES (1);\n")
    installed.write("helpers/seeding.py", "def seed_order(db):\n    db.run_file(\"seed.sql\")\n")
    r = scan(installed, "from helpers import seeding\n\ndef test_x(db):\n    seeding.seed_order(db)\n")
    assert counts(r).get("E''-B") == 1 and r.returncode == 1, r.stdout


def test_helper_scan_can_be_disabled(installed):
    hc_config(installed, helper_scan=False)
    installed.write("helpers/seeding.py", "def seed_order(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n")
    r = scan(installed, "from helpers import seeding\n\ndef test_x(db):\n    seeding.seed_order(db)\n")
    assert "E''-B" not in counts(r), r.stdout


def test_restore_retired_by_default_and_can_be_revived(installed):
    body = "def test_x():\n    pass\n    # teardown：還原成原值\n"
    r = scan(installed, body)
    assert "C" not in counts(r) and r.returncode == 0, r.stdout
    hc_config(installed, retire_categories=[])
    r = scan(installed, body)
    assert counts(r).get("C") == 1 and r.returncode == 0, r.stdout


def test_retire_blocking_category_is_honoured_without_crash(installed):
    # 退役的類別連阻擋類也照設定不列（專案明示取捨）；掃描與 --baseline 都不能因此崩潰
    r = scan(installed, "ORDER_ID = 999\n")
    assert counts(r).get("A") == 1 and r.returncode == 1, r.stdout
    hc_config(installed, retire_categories=["HARD", "RESTORE"])
    for args in ((), ("--write-baseline", "--why", "初始"), ("--baseline",)):
        r = installed.tool("hardcode_check.py", "all", *args)
        assert r.returncode == 0 and "Traceback" not in r.stderr and "A" not in counts(r), (args, r.stdout, r.stderr)


# ---------------- D 類：業務代碼格式（設定才啟用）----------------

CODE_PATTERN = {"name": "partner_code", "regex": "[\"'](0[A-Z]{2}\\d{6})[\"']",
                "numeric_regex": "[\"'](\\d{6})[\"']", "context_regex": "(?i)partner|company_id",
                "fake_regex": "(?i)0ZZ\\d{6}|NONEXIST|DUMMY"}


def test_code_pattern_off_by_default(installed):
    r = scan(installed, "CODE = \"0XY123456\"\n\ndef test_x():\n    pass\n")
    assert r.returncode == 0 and counts(r) == {}, r.stdout


def test_code_pattern_from_config(installed):
    hc_config(installed, code_patterns=[CODE_PATTERN])
    body = ('def test_x(api):\n    api.get("/p", params={"code": "0XY123456"})\n'
            '    api.get("/p", params={"partner": "123456"})\n'
            '    api.get("/p", params={"amount": "123456"})\n'
            '    api.get("/p", params={"code": "0ZZ000001"})\n')
    r = scan(installed, body)
    assert counts(r).get("D") == 2 and r.returncode == 1, r.stdout


# ---------------- F：兩種判準 ----------------

def test_account_rule_uppercase_alias(installed):
    hc_config(installed, account_rule="uppercase_alias", alias_context=["owner", "alias"])
    body = ('def test_x(api, order):\n    api.post("/o", json={"owner": "JDOE"})\n'
            '    api.post("/o", json={"owner": "QAUSER"})\n'
            '    assert order.alias == "MARY"\n'
            '    api.post("/o", json={"title": "JDOE"})\n')
    r = scan(installed, body)
    c = counts(r)
    assert c.get("F") == 1 and c.get("F'") == 1 and r.returncode == 1, r.stdout


def test_account_rule_invalid_value_is_config_error(installed):
    hc_config(installed, account_rule="maybe")
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and "account_rule" in r.stderr, r.stdout + r.stderr


# ---------------- 豁免：命名慣例 ----------------

@pytest.mark.parametrize("prefix", ["NONEXISTENT", "PLACEHOLDER", "MISSING", "NOT_FOUND",
                                    "INVALID", "FAKE", "DUMMY", "BAD"])
def test_intentional_prefixes_exempt(installed, prefix):
    r = scan(installed, "%s_ORDER_ID = 999\n" % prefix)
    assert r.returncode == 0 and "A" not in counts(r), r.stdout


def test_intentional_prefix_list_comes_from_config(installed):
    installed.config(intentional_prefixes=["GHOST"])
    r = scan(installed, "GHOST_ORDER_ID = 1\nBAD_ORDER_ID = 2\n")
    c = counts(r)
    assert c.get("A") == 1 and "BAD_ORDER_ID" in r.stdout and "GHOST_ORDER_ID" not in r.stdout.split("修法")[0]
    assert "刻意值命名慣例（qa-webwright.json intentional_prefixes，工具自動不列）：GHOST_*" in r.stdout


def test_dict_hint_and_fake_identity_exempt(installed):
    body = ("STATUS_ID = 3\nROLE_ID = 1\n\ndef test_x(page, api):\n    login(page, username=\"QAUSER1\")\n"
            "    api.post('/o', json={'owner': 'bob@example.com'})\n")
    r = scan(installed, body)
    assert r.returncode == 0 and counts(r) == {}, r.stdout


# ---------------- 豁免：註解與 docstring 不計 ----------------

def test_comments_and_docstrings_not_counted(installed):
    body = ('"""模組說明：以前寫死 ORDER_ID = 1133，也曾 INSERT INTO orders，owner="JDOE"。\n'
            'SELECT TOP 1 id FROM orders WHERE x=\'y\'\n"""\n'
            "# ORDER_ID = 1133\n# db.execute(\"INSERT INTO orders VALUES (1)\")\n\n"
            "def test_x():\n    \"\"\"不可寫 login(username=\"JDOE\")。\"\"\"\n    pass\n")
    r = scan(installed, body)
    assert r.returncode == 0 and counts(r) == {}, r.stdout


def test_sql_in_triple_quoted_argument_is_code(installed):
    body = 'def test_x(db):\n    db.execute("""\n        INSERT INTO orders (title) VALUES (\'x\')\n    """)\n'
    r = scan(installed, body)
    assert counts(r).get("E") == 1, r.stdout


# ---------------- 放行標籤：封閉類別＋產品端證據 ----------------

WRITE = "def seed(db):\n    %s\n    db.execute(\"INSERT INTO orders (title) VALUES ('E2E-x')\")\n"


def test_categorized_tag_with_evidence_releases(installed):
    evidence(installed)
    r = scan(installed, WRITE % tag())
    assert r.returncode == 0 and "E" not in counts(r) and "R" not in counts(r), r.stdout


@pytest.mark.parametrize("note,reason", [
    ("# SCAN-REVIEWED: safe — 該狀態只由上游 webhook 產生，產品端沒有入口", "非固定格式"),
    ("# SCAN-REVIEWED: real — 已開單追蹤", "非固定格式"),
    (tag(cat="NOPE"), "不在"),
    (tag(ev="src/app/Missing.cs:3"), "證據檔不存在"),
    (tag(ev=EVIDENCE + ":99"), "超出檔長"),
    (tag(ev="tests/e2e/helpers/x.py:1"), "產品端"),
    ("# SCAN-REVIEWED: safe[UPSTREAM] — 只寫了理由", "缺證據"),
    ("# SCAN-REVIEWED: safe[UPSTREAM] — 理由 — 證據 少了行號", "格式不符"),
])
def test_invalid_tag_not_released_and_reported(installed, note, reason):
    evidence(installed)
    r = scan(installed, WRITE % note)
    c = counts(r)
    assert c.get("E") == 1 and c.get("R") == 1 and r.returncode == 1, r.stdout
    assert reason in r.stdout, r.stdout


def test_docstring_tag_and_whole_file_exemption_removed(installed):
    evidence(installed)
    body = ('"""【測試資料來源】訂單的「已出貨」狀態只由上游推送 webhook 產生，產品端沒有入口。\n"""\n'
            'def seed(db):\n    """%s\n    """\n'
            "    cur = db.execute(\"INSERT INTO orders (title) VALUES ('E2E-ship')\")\n"
            "    try:\n        pass\n    finally:\n"
            "        db.execute(\"DELETE FROM orders WHERE id = %%d\" %% cur.lastrowid)\n") % tag()
    r = scan(installed, body)
    assert counts(r).get("E") == 1 and r.returncode == 1, r.stdout


def test_write_inside_finally_is_listed(installed):
    body = ("def test_x(db):\n    old = db.query('SELECT title FROM orders WHERE id = ?', (1,))\n    try:\n"
            "        pass\n    finally:\n        if old:\n"
            "            db.execute(\"UPDATE orders SET title = ? WHERE id = 1\", (old,))\n")
    r = scan(installed, body)
    assert counts(r).get("E") == 1, r.stdout


def test_time_category_only_releases_time_columns(installed):
    evidence(installed)
    ok = "def t(db):\n    %s\n    db.execute(\"UPDATE orders SET ShippedAt = '2020-01-01' WHERE id = 1\")\n" % tag("TIME")
    r = scan(installed, ok)
    assert "E" not in counts(r), r.stdout
    bad = "def t(db):\n    %s\n    db.execute(\"UPDATE orders SET ShippedAt = '2020-01-01', title = 'x' WHERE id = 1\")\n" % tag("TIME")
    r = scan(installed, bad)
    assert counts(r).get("E") == 1, r.stdout


def _dir_link(link, target):
    """建資料夾連結：先試 symlink（POSIX、或 Windows 開發人員模式），不行再試 junction（Windows 免權限）。"""
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.symlink(str(target), str(link), target_is_directory=True)
        return
    except (OSError, NotImplementedError):
        pass
    try:
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    except (ImportError, OSError) as e:
        pytest.skip("無法建立資料夾連結：%s" % e)


@pytest.mark.parametrize("where,reason", [("outside", "專案根之外"), ("tests", "不是產品端")])
def test_evidence_through_link_must_land_in_product_code(installed, tmp_path, where, reason):
    # 字面路徑像產品端，實際經連結指到專案根外或 tests 底下：不算證據
    evidence(installed)
    target = (tmp_path / "elsewhere") if where == "outside" else (installed.root / "tests" / "e2e" / "helpers" / "fake")
    target.mkdir(parents=True, exist_ok=True)
    (target / "Fake.cs").write_text("a\nb\nc\n", encoding="utf-8")
    _dir_link(installed.root / "src" / "app" / "linked", target)
    r = scan(installed, WRITE % tag(ev="src/app/linked/Fake.cs:3"))
    c = counts(r)
    assert c.get("E") == 1 and c.get("R") == 1 and r.returncode == 1, r.stdout
    assert reason in r.stdout, r.stdout


def test_evidence_root_is_configurable(installed):
    (installed.e2e / "prod" / "Svc.cs").parent.mkdir(parents=True, exist_ok=True)
    (installed.e2e / "prod" / "Svc.cs").write_text("a\nb\nc\n", encoding="utf-8")
    hc_config(installed, evidence_root=".")
    r = scan(installed, WRITE % tag(ev="prod/Svc.cs:3"))
    assert "E" not in counts(r) and r.returncode == 0, r.stdout


def test_review_categories_from_config(installed):
    evidence(installed)
    hc_config(installed, review_categories=[{"code": "LEGACY", "name": "舊系統匯入", "limit": "只由匯入批次產生",
                                             "aliases": ["匯入"], "write_only": False, "decided": "test"}])
    r = scan(installed, WRITE % tag("LEGACY"))
    assert "E" not in counts(r), r.stdout
    r = scan(installed, WRITE % tag("UPSTREAM"))
    assert counts(r).get("E") == 1 and counts(r).get("R") == 1, r.stdout


# ---------------- --list-categories ----------------

def test_list_categories_json_default(installed):
    r = installed.tool("hardcode_check.py", "--list-categories", "--json")
    assert r.returncode == 0, r.stdout + r.stderr
    data = json.loads(r.stdout)
    codes = [c["code"] for c in data["categories"]]
    assert codes == ["WORKFLOW", "UPSTREAM", "EXTERNAL", "DIR", "TIME", "BADDATA", "DICT"]
    assert all(c["name"] and c["limit"] and c["aliases"] for c in data["categories"])
    assert "plugin 預設" in data["source"]


def test_list_categories_follows_config(installed):
    hc_config(installed, dict_tables=["order_types"],
              review_categories=[{"code": "X1", "name": "甲", "limit": "乙", "aliases": ["丙"], "write_only": True}])
    r = installed.tool("hardcode_check.py", "--list-categories", "--json")
    data = json.loads(r.stdout)
    assert [c["code"] for c in data["categories"]] == ["X1"] and data["dict_tables"] == ["order_types"]
    assert "qa-webwright.json" in data["source"]
    r = installed.tool("hardcode_check.py", "--list-categories")
    assert r.returncode == 0 and "  X1" in r.stdout and "order_types" in r.stdout, r.stdout


# ---------------- G-REVIEWED ----------------

G_BODY = ("from helpers import identity\n\ndef make_order(api, owner=None):\n{note}    if owner is None:\n"
          "        owner = identity.current_user_code()\n    return api.post('/orders', json={{\"owner\": owner}})\n")


def test_g_reviewed_safe(installed):
    note = "    # G-REVIEWED: safe — 後端 OrderCommand.owner 標 JsonIgnore，由 token 灌入（2026-09-20）\n"
    r = scan(installed, G_BODY.format(note=note))
    c = counts(r)
    assert "G" not in c and c.get("G'") == 1, r.stdout


def test_g_reviewed_lenient_by_default(installed):
    r = scan(installed, G_BODY.format(note="    # G-REVIEWED: safe 後端標 JsonIgnore\n"))
    c = counts(r)
    assert "G" not in c and c.get("G'") == 1, r.stdout


@pytest.mark.parametrize("note", [
    "    # G-REVIEWED: safe — 後端標 JsonIgnore\n",               # 缺日期
    "    # G-REVIEWED: safe（2026-09-20）\n",                     # 缺證據
    "    # G-REVIEWED: maybe — 不確定（2026-09-20）\n",            # 結論錯
])
def test_g_reviewed_strict_mode(installed, note):
    hc_config(installed, g_reviewed_strict=True)
    r = scan(installed, G_BODY.format(note=note))
    c = counts(r)
    assert c.get("G") == 1 and c.get("覆核註記格式錯誤") == 1, r.stdout


# ---------------- H 類放行 ----------------

def test_borrow_bound_or_seeded_on_miss(installed):
    body = ("def test_bound(db, oid):\n    db.query(f\"SELECT TOP 1 id FROM orders WHERE id = {oid}\")\n\n"
            "def test_seeded(db):\n    rows = db.query(\"SELECT TOP 1 id FROM orders WHERE status = 'open'\")\n"
            "    return rows[0] if rows else create_order(db)\n")
    r = scan(installed, body)
    c = counts(r)
    assert "H" not in c and c.get("H-FB") == 1 and r.returncode == 0, r.stdout


def test_dbapi_placeholder_binding_needs_variable_params(installed):
    """`?`／`:name` 佔位：參數是變數＝綁定自造列；參數全是字面值＝綁的是寫死的狀態值，照列 H。"""
    r = scan(installed, 'def test_x(db, oid):\n    db.query("SELECT TOP 1 id FROM orders WHERE id = ?", (oid,))\n'
                        '    db.query("SELECT TOP 1 id FROM orders WHERE id = :oid", {"oid": oid})\n')
    assert "H" not in counts(r), r.stdout
    r = scan(installed, 'def test_x(db):\n    db.query("SELECT TOP 1 id FROM orders WHERE status = ?", ("paid",))\n')
    assert counts(r).get("H") == 1 and r.returncode == 1, r.stdout


def test_global_singleton_from_config(installed):
    hc_config(installed, global_singletons=[{"table": "settings", "keys": {"scope": ["0"]},
                                            "evidence": "src/app/SettingsReader.cs:10"}])
    body = ("def test_x(db):\n    v = db.query(\"SELECT TOP 1 value FROM settings WHERE scope = 0\")\n    assert v\n")
    r = scan(installed, body)
    assert "H" not in counts(r) and r.returncode == 0, r.stdout


def test_global_singleton_requires_evidence(installed):
    hc_config(installed, global_singletons=[{"table": "settings", "keys": {"scope": ["0"]}}])
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and "evidence" in r.stderr, r.stdout + r.stderr


def test_global_singleton_requires_keys(installed):
    hc_config(installed, global_singletons=[{"table": "settings", "keys": {},
                                            "evidence": "src/app/SettingsReader.cs:10"}])
    r = scan(installed, "def test_x(db):\n    v = db.query(\"SELECT TOP 1 value FROM settings WHERE owner = 'u1'\")\n")
    assert r.returncode == 2 and "keys" in r.stderr, r.stdout + r.stderr


@pytest.mark.parametrize("key", ["verbs", "tables"])
def test_release_empty_allow_list_is_config_error(installed, key):
    hc_config(installed, review_categories=[{"code": "X1", "release": {key: []}}])
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and key in r.stderr, r.stdout + r.stderr


def test_cross_identity_helper_from_config(installed):
    hc_config(installed, cross_identity_helper={"name": "query_other", "module": "helpers.identity_x"})
    body = ("from helpers.identity_x import query_other\n\ndef test_x():\n"
            "    query_other(\"SELECT TOP 1 id FROM orders WHERE owner <> 'me'\", purpose=\"權限隔離\")\n")
    r = scan(installed, body)
    assert "H" not in counts(r), r.stdout


# ---------------- I 類（設定才啟用）----------------

def test_forbidden_helpers_and_tables(installed):
    body = ("def test_x(db):\n    issue_token_directly(db)\n"
            "    db.execute(\"INSERT INTO access_tokens (t) VALUES (1)\")\n")
    r = scan(installed, body)
    assert "I" not in counts(r), r.stdout
    hc_config(installed, forbidden_helpers=["issue_token_directly"], forbidden_write_tables=["access_tokens"])
    r = scan(installed, body)
    assert counts(r).get("I") == 2 and r.returncode == 1, r.stdout


@pytest.mark.parametrize("stmt", [
    'db.execute(\n        "INSERT INTO "  # 說明\n        "access_tokens (t) VALUES (1)")',
    'db.execute(\n        "UPDATE "  # 說明\n        "access_tokens SET t = 1")',
    'db.execute("""INSERT INTO\n        access_tokens (t) VALUES (1)""")',
    'db.execute("""UPDATE\n        access_tokens SET t = 1""")',
    'db.execute("MERGE INTO access_tokens AS t USING src AS s ON t.id = s.id WHEN MATCHED THEN DELETE;")',
])
def test_forbidden_tables_whole_statement_not_released_by_other_tag(installed, stmt):
    # 動詞與表名拆在不同行、或本行比對認不出的寫法（MERGE）：整條語句看，一般類別標籤不放行禁寫表
    evidence(installed)
    hc_config(installed, forbidden_write_tables=["access_tokens"])
    r = scan(installed, "def test_x(db):\n    " + tag() + "\n    " + stmt + "\n")
    assert counts(r).get("I") == 1 and r.returncode == 1, r.stdout


def test_forbidden_tables_in_referenced_sql_file_not_released_by_other_tag(installed):
    # 禁寫表的 SQL 搬進被引用的 .sql 檔：一般類別標籤放行了 E，I 類照樣要列（不允許例外）
    evidence(installed)
    hc_config(installed, forbidden_write_tables=["access_tokens"])
    installed.write("orders/grant.sql", "INSERT INTO access_tokens (t) VALUES (1);\n")
    body = ("import subprocess\n\ndef test_x():\n    " + tag() + "\n"
            "    subprocess.run([\"sqlcmd\", \"-i\", \"grant.sql\"])\n")
    r = scan(installed, body)
    assert counts(r).get("I") == 1 and r.returncode == 1, r.stdout


@pytest.mark.parametrize("kw, field", [
    ({"extra_blocking": ["AUTOFIL"]}, "extra_blocking"),
    ({"extra_blocking": ["autofill"]}, "extra_blocking"),
    ({"retire_categories": ["RESTOR"]}, "retire_categories"),
    ({"reference_only": ["DBWRITE_SKELETN"]}, "reference_only"),
    ({"max_plus_one": "false"}, "max_plus_one"),
    ({"helper_scan": "false"}, "helper_scan"),
])
def test_hardcode_category_names_and_switches_validated(installed, kw, field):
    # 類別名拼錯會被靜默忽略（extra_blocking 拼錯＝那一類維持不擋）；開關寫成字串 "false" 會被當成開
    hc_config(installed, **kw)
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and field in r.stdout + r.stderr, r.stdout + r.stderr


def test_hardcode_section_key_typo_is_config_error(installed):
    # 鍵名拼錯（forbiden_write_tables）＝那一類檢查靜默關掉 → 設定錯誤；底線開頭的鍵是註解
    hc_config(installed, forbiden_write_tables=["access_tokens"], _note="x")
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and "forbiden_write_tables" in r.stdout + r.stderr and "_note" not in r.stdout + r.stderr, \
        r.stdout + r.stderr


@pytest.mark.parametrize("patch, field", [
    ({"release": {"tables_from": "dict_table"}}, "release.tables_from"),
    ({"release": {"table": ["dict_x"]}}, "release` 有不認得的鍵"),
    ({"relase": {"tables_from": "dict_tables"}}, "有不認得的鍵 ['relase']"),
    # 型別寫錯不可當成沒設：columns_regex 空字串／0／清單會讓欄位限制消失
    ({"release": {"verbs": ["UPDATE"], "columns_regex": ""}}, "columns_regex` 要是非空字串"),
    ({"release": {"verbs": ["UPDATE"], "columns_regex": 0}}, "columns_regex` 要是非空字串"),
    ({"release": {"verbs": ["UPDATE"], "columns_regex": []}}, "columns_regex` 要是非空字串"),
    ({"release": {"verbs": ["INSERT"], "insert_select_only": "false"}}, "insert_select_only` 要是 true／false"),
])
def test_review_category_key_typo_is_config_error(installed, patch, field):
    # 鍵名寫錯不可靜默變成「不限制」（拼錯的 release 鍵＝該類別放行所有寫入）
    evidence(installed)
    import importlib.util, os, sys
    tools = os.path.join(os.path.dirname(__file__), "..", "skills", "browser-qa", "tools")
    sys.path.insert(0, tools)
    spec = importlib.util.spec_from_file_location("hardcode_check", os.path.join(tools, "hardcode_check.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    cats = [dict(c) for c in m.DEFAULT_REVIEW_CATEGORIES]
    for c in cats:
        if c["code"] == "DICT":
            c.pop("release")
            c.update(patch)
    hc_config(installed, review_categories=cats)
    r = scan(installed, "def test_x(db):\n    " + tag("DICT") + "\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n")
    assert r.returncode == 2 and field in r.stdout + r.stderr, r.stdout + r.stderr


# ---------------- 阻擋類設定 ----------------

def test_extra_blocking_promotes_reference_class(installed):
    hc_config(installed, extra_blocking=["AUTOFILL"])
    r = scan(installed, G_BODY.format(note=""))
    assert r.returncode == 1 and "G" in r.stdout.split("阻擋類（")[1].split("）")[0], r.stdout


def test_reference_only_demotes_blocking_class(installed):
    hc_config(installed, reference_only=["DBWRITE_SKELETON"])
    r = scan(installed, "def test_x(db):\n    db.execute(\"INSERT INTO users (name) VALUES ('x')\")\n")
    assert counts(r).get("E'") == 1 and r.returncode == 0, r.stdout


def test_write_scope_listed_uses_biz_tables(installed):
    hc_config(installed, write_scope="listed")
    installed.config(biz_tables=["invoices"])
    body = "def test_x(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n"
    r = scan(installed, body)
    assert "E" not in counts(r)
    r = scan(installed, body.replace("orders", "invoices"))
    assert counts(r).get("E") == 1


def test_write_scope_listed_applies_to_helper_index(installed):
    # 共用函式寫的表不在範圍內時，呼叫它的測試也不算 E''（與直接寫入同一套範圍）
    hc_config(installed, write_scope="listed")
    installed.config(biz_tables=["invoices"])
    helper = "def seed(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n"
    caller = "from helpers import seeding\n\ndef test_x(db):\n    seeding.seed(db)\n"
    installed.write("helpers/seeding.py", helper)
    r = scan(installed, caller)
    assert "E''-B" not in counts(r) and r.returncode == 0, r.stdout
    installed.write("helpers/seeding.py", helper.replace("orders", "invoices"))
    r = scan(installed, caller)
    assert counts(r).get("E''-B") == 1 and r.returncode == 1, r.stdout


def test_fix_hint_lines_override(installed):
    hc_config(installed, fix_hint_lines=["自訂修法第一行", "自訂修法第二行"])
    r = scan(installed, "ORDER_ID = 1\n")
    assert "自訂修法第一行" in r.stdout and "三選一" not in r.stdout, r.stdout


# ---------------- baseline：計數式（format 2）----------------

TWO_WRITES = ("def a(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (1)\")\n\n\n"
              "def b(db):\n    db.execute(\"INSERT INTO orders (t) VALUES (2)\")\n")
FP = "DBWRITE|orders/test_x.py|INSERT orders"


def _bl(p, payload):
    path = p.e2e / "_reports" / "hardcode-baseline.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_baseline_count_extra_occurrence_is_new(installed):
    _bl(installed, {"format": 2, "fingerprints": {FP: 1}})
    r = scan(installed, TWO_WRITES, "orders/test_x.py", "--baseline")
    assert r.returncode == 1 and "存量豁免 1 處" in r.stdout and "本次**新增**阻擋類違規：1 處" in r.stdout, r.stdout


def test_baseline_legacy_list_counts_one_each(installed):
    _bl(installed, {"fingerprints": [FP]})
    r = scan(installed, TWO_WRITES, "orders/test_x.py", "--baseline")
    assert r.returncode == 1 and "舊格式" in r.stdout and "本次**新增**阻擋類違規：1 處" in r.stdout, r.stdout


def test_write_baseline_converts_legacy_and_writes_counts(installed):
    path = _bl(installed, {"fingerprints": [FP]})
    installed.write("orders/test_x.py", TWO_WRITES)
    r = installed.tool("hardcode_check.py", "all", "--write-baseline", "--why", "轉成計數式")
    assert r.returncode == 0 and "[轉換]" in r.stdout, r.stdout
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["format"] == 2 and data["fingerprints"] == {FP: 2} and data["total"] == 2
    r = installed.tool("hardcode_check.py", "all", "--baseline")
    assert r.returncode == 0 and "本次**新增**阻擋類違規：0 處" in r.stdout, r.stdout


def test_write_baseline_refuses_raised_count(installed):
    _bl(installed, {"format": 2, "fingerprints": {FP: 1}})
    installed.write("orders/test_x.py", TWO_WRITES)
    r = installed.tool("hardcode_check.py", "all", "--write-baseline", "--why", "x")
    assert r.returncode == 2 and "登記 1 處 → 現在 2 處" in r.stdout, r.stdout
    r = installed.tool("hardcode_check.py", "all", "--write-baseline", "--why", "判準改了", "--allow-raise")
    assert r.returncode == 0, r.stdout


def test_write_baseline_partial_scan_refused(installed):
    installed.write("orders/test_x.py", TWO_WRITES)
    r = installed.tool("hardcode_check.py", "orders", "--write-baseline", "--why", "x")
    assert r.returncode == 2 and "全範圍" in r.stdout, r.stdout


def test_broken_count_baseline_is_error(installed):
    _bl(installed, {"format": 2, "fingerprints": {FP: "two"}})
    r = scan(installed, TWO_WRITES, "orders/test_x.py", "--baseline")
    assert r.returncode == 2 and "QA-TOOL-RESULT: baseline-error" in r.stdout, r.stdout


# ---------------- 輸出與參數 ----------------

def test_md_output(installed, tmp_path):
    out = tmp_path / "report.md"
    r = scan(installed, "ORDER_ID = 1\n", "orders/test_x.py", "--md", str(out))
    text = out.read_text(encoding="utf-8")
    assert "## 總計" in text and "orders/test_x.py" in text and "| 是 |" in text
    assert r.returncode == 1


def test_probe_flag_removed(installed):
    """--probe 不提供，明確拒絕而不是靜默忽略。"""
    r = installed.tool("hardcode_check.py", "all", "--probe")
    assert r.returncode == 2 and "--probe" in r.stdout
    src = (installed.e2e / "tools" / "hardcode_check.py").read_text(encoding="utf-8")
    usage = src.split("## 類別")[0]
    assert "--probe" not in usage  # 用法段不宣稱有 --probe


def test_review_db(installed):
    import sqlite3
    scan(installed, G_BODY.format(note=""))
    r = installed.tool("hardcode_check.py", "all", "--review-db")
    assert "[review-db]" in r.stdout
    con = sqlite3.connect(str(installed.e2e / ".runs" / "results.sqlite"))
    assert con.execute("SELECT status FROM hygiene_g_reviews").fetchall() == [("pending",)]
    con.close()


def test_invalid_regex_in_new_key_is_config_error(installed):
    hc_config(installed, code_patterns=[{"name": "x", "regex": "["}])
    r = scan(installed, "def test_x():\n    pass\n")
    assert r.returncode == 2 and "code_patterns" in r.stderr, r.stdout + r.stderr


def test_snip_masks_bearer_and_url_credentials():
    """違規清單的片段可能轉交他人：Bearer／Basic 值與網址內嵌帳密要遮罩，其他內容保留。"""
    import importlib
    import sys
    import pathlib
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "skills" / "browser-qa" / "tools"))
    h = importlib.import_module("hardcode_check")
    assert h._snip('headers = {"Authorization": "Bearer abc.def.ghi"}') == 'headers = {"Authorization": "Bearer ***"}'
    assert h._snip("auth = 'Basic dXNlcjpwYXNz'") == "auth = 'Basic ***'"
    assert h._snip('basic_auth = "Basic dXNlcjpwYXNz"') == 'basic_auth = "Basic ***"'
    assert h._snip('AUTH_HEADER = "Basic dXNlcjpwYXNz"') == 'AUTH_HEADER = "Basic ***"'
    assert h._snip('h = {"Authorization": "Bearer abcdefghij"}') == 'h = {"Authorization": "Bearer ***"}'
    assert h._snip('API = "https://bob:Hunter2@api.example.com/v1"') == 'API = "https://bob:***@api.example.com/v1"'
    assert h._snip('URL = "https://api.example.com:8443/v1"') == 'URL = "https://api.example.com:8443/v1"'
    assert h._snip('token = "s3cr3t"') == 'token = "***"'
    assert h._snip('{"a": "BEARER tok123"}') == '{"a": "BEARER ***"}'
    for s in ['assert page.title == "Basic info"', '# Basic flow test for login', 'doc = "Bearer tokens expire"',
              'REPO = "ssh://git@github.com/org/repo"', 'mail = "user@example.com"', 'URL = "http://localhost:8080/api"']:
        assert h._snip(s) == s, s
