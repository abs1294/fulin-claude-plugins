"""三層登記：CATALOG 版面／計數口徑／xfail 彙集／drift 判準／資料夾集合（預設＝既有專案行為，可設定）。"""
import json
import re
import sqlite3

from conftest import _env  # noqa: F401  (共用環境清理)


COV = "\n".join([
    "# orders/ 情境覆蓋 訂單",
    "",
    "| 使用情境（白話） | 測試函式 | 覆蓋 |",
    "|---|---|---|",
    "| 建立訂單後在列表看得到 | `test_o.py::test_a` | ✅ |",
    "| 取消訂單 | `test_o.py::test_b` | ⚠️ 缺讀回 |",
    "| 退款（說明裡提到 ✅ 字樣） | `test_o.py::test_c` | ❌ |",
    "",
    "## 🔒 鎖定 bug",
    "",
    "| 情境 | 位置 | 狀態 |",
    "|---|---|---|",
    "| 退款金額未歸零 | `test_o.py::test_c` | ⚠️ xfail 鎖定 |",
    "",
    "## 本資料夾 xfail / skip",
    "",
    "| 測試函式 | 標記 | 原因 |",
    "|---|---|---|",
    "| `test_o.py::test_c` | xfail(strict) | 退款未歸零 |",
    "",
    "### 子表：環境限制",
    "",
    "| 情境 | 條件 | 說明 |",
    "|---|---|---|",
    "| 外部寄信 | skipif | 沒有寄信服務 |",
    "",
    "## 其他備註",
    "",
    "| 備註 | 值 |",
    "|---|---|",
    "| 不屬於 xfail 節 | 1 |",
    "",
])
TESTS = "def test_a():\n    pass\n\n\ndef test_b():\n    pass\n\n\ndef test_c():\n    pass\n"


def _setup(p):
    p.write("orders/test_o.py", TESTS)
    p.write("orders/COVERAGE.md", COV)


def _row(cat, folder="orders"):
    line = [ln for ln in cat.splitlines() if ln.startswith("| `%s/`" % folder)][0]
    return [c.strip() for c in line.strip().strip("|").split("|")]


def test_w2_catalog_default_layout_matches_project(installed):
    _setup(installed)
    r = installed.tool("gen_catalog.py")
    assert r.returncode == 0, r.stdout
    cat = installed.read("CATALOG.md")
    # 表頭 10 欄、含「未登記⚠️」，無通過／失敗／其他／漂移
    assert "| 資料夾 | 說明 | 情境數 | 函式數 | ✅ | ⚠️ | ❌ | 最後執行 | 批次 | 未登記⚠️ |" in cat
    assert "|---|---|--:|--:|--:|--:|--:|---|---|--:|" in cat
    cells = _row(cat)
    assert len(cells) == 10, cells
    # all_rows 口徑：情境 3＋鎖定表頭 1＋鎖定 1＋xfail 1＋子表表頭 1＋子表 1＋其他備註表頭 1＋1 = 10
    # ✅ 看整列：情境 1（列 1）＋情境欄寫了 ✅ 的列 3 → 2；❌ 0（列 3 先命中 ✅）；⚠️：列 2＋鎖定列 → 2
    assert cells[2] == "10" and cells[3] == "3", cells
    assert (cells[4], cells[5], cells[6]) == ("2", "2", "0"), cells
    assert cells[9] == "—"  # 無孤兒
    # 檔頭與專案版逐行相同（重生指令／漂移檢查兩行）
    assert "> 3. `CATALOG.md` — 本檔，薄索引（腳本生成）" in cat
    assert "> 重生指令：`python tools/gen_catalog.py`\n> 漂移檢查：`python tools/drift_check.py all`" in cat
    assert "- 文件未登記的測試函式（孤兒）共 **0** 個" in cat
    # xfail 彙集：3 欄、無資料夾欄，收到下一個 ## 為止（含 ### 子表與其表頭），不收「其他備註」
    sec = cat.split("## 已知 xfail / skip 一覽（自各 COVERAGE.md 匯集）", 1)[1].split("\n---\n", 1)[0]
    assert "| 測試函式 | 標記 | 原因 |" in sec
    assert "| `test_o.py::test_c` | xfail(strict) | 退款未歸零 |" in sec
    assert "| 情境 | 條件 | 說明 |" in sec and "| 外部寄信 | skipif | 沒有寄信服務 |" in sec
    assert "不屬於 xfail 節" not in sec and "`orders/` |" not in sec
    # 鎖定節：3 欄、來自 COVERAGE
    lk = cat.split("## 🔒 鎖定 bug", 1)[1]
    assert "| 情境 | 位置 | 狀態 |" in lk and "| 退款金額未歸零 | `test_o.py::test_c` | ⚠️ xfail 鎖定 |" in lk


def test_w2_catalog_plugin_layout_still_available(installed):
    _setup(installed)
    installed.config(catalog={"columns": ["folder", "title", "scen", "funcs", "ok", "partial", "missing", "last_date",
                                          "batch", "passed", "failed", "other", "drift"], "folder_column": True},
                     coverage={"count_mode": "scenario_table", "xfail_collect": "titled_tables"})
    assert installed.tool("gen_catalog.py").returncode == 0
    cat = installed.read("CATALOG.md")
    cells = _row(cat)
    assert len(cells) == 13 and cells[2] == "3", cells
    # 只看「覆蓋」欄：✅1 ⚠️1 ❌1
    assert (cells[4], cells[5], cells[6]) == ("1", "1", "1"), cells
    assert "| `orders/` | `test_o.py::test_c` | xfail(strict) | 退款未歸零 |" in cat
    assert "外部寄信" not in cat.split("## 🔒")[0].split("## 已知")[1]   # titled_tables 不收 ### 子表
    assert "漂移（孤兒＋幽靈＋佔位）" in cat


def test_w2_catalog_static_sections_and_locked_file(installed):
    _setup(installed)
    installed.write("catalog-run.md", "> 分批跑法\n\n```\npytest orders -n 3\n```\n")
    installed.write("catalog-locked.md", "> 完整描述見備份\n\n| 情境 | 位置 | 狀態 |\n|---|---|---|\n| 甲 | a.js | ⚠️ |\n| 乙 | b.js | ⚠️ |\n")
    installed.config(catalog={"static_sections": [
        {"title": "跑法（沿用分批策略）", "file": "catalog-run.md", "position": "before_locked"},
        {"title": "附記", "text": "本節是內文", "position": "after_locked"}],
        "locked_source": "file:catalog-locked.md"})
    r = installed.tool("gen_catalog.py")
    assert r.returncode == 0, r.stdout
    assert "locked rows=2" in r.stdout, r.stdout
    cat = installed.read("CATALOG.md")
    i_run, i_lock, i_note = cat.index("## 跑法（沿用分批策略）"), cat.index("## 🔒 鎖定 bug"), cat.index("## 附記")
    assert i_run < i_lock < i_note
    assert "## 跑法（沿用分批策略）\n\n> 分批跑法\n\n```\npytest orders -n 3\n```\n\n---\n\n## 🔒 鎖定 bug\n\n> 完整描述見備份" in cat
    assert "退款金額未歸零" not in cat.split("## 🔒 鎖定 bug", 1)[1]   # file 來源不再匯集 COVERAGE
    assert cat.endswith("本節是內文\n")


def test_w2_catalog_missing_section_file_refuses(installed):
    _setup(installed)
    installed.config(catalog={"static_sections": [{"title": "跑法", "file": "nope.md"}]})
    r = installed.tool("gen_catalog.py")
    assert r.returncode == 1 and "nope.md" in r.stdout, r.stdout
    assert not (installed.e2e / "CATALOG.md").exists()


def test_w2_catalog_section_file_cannot_escape(installed):
    _setup(installed)
    installed.config(catalog={"locked_source": "file:../../secret.md"})
    r = installed.tool("gen_catalog.py")
    assert r.returncode == 1 and "參數檔所在目錄底下" in r.stdout, r.stdout


def test_w2_catalog_out_writes_elsewhere_only(installed, tmp_path):
    _setup(installed)
    out = tmp_path / "x" / "CAT.md"
    r = installed.tool("gen_catalog.py", "--out", str(out))
    assert r.returncode == 0, r.stdout
    assert out.exists() and "## 資料夾索引" in out.read_text(encoding="utf-8")
    assert not (installed.e2e / "CATALOG.md").exists()


def test_w2_catalog_last_run_excludes_target_site_batches(installed):
    _setup(installed)
    installed.pytest("orders", env={"QA_BATCH": "local-1"})
    installed.pytest("orders", env={"QA_BATCH": "nightly@devsite"})
    assert installed.tool("gen_catalog.py").returncode == 0
    assert _row(installed.read("CATALOG.md"))[8] == "local-1"
    installed.config(runs={"exclude_batch_like": []})
    assert installed.tool("gen_catalog.py").returncode == 0
    assert _row(installed.read("CATALOG.md"))[8] == "nightly@devsite"


def test_w2_config_rejects_bad_catalog_values(installed):
    _setup(installed)
    for bad, word in ((
            {"catalog": {"columns": ["folder", "nope"]}}, "nope"),
            ({"coverage": {"count_mode": "x"}}, "count_mode"),
            ({"catalog": {"static_sections": [{"title": "t", "file": "a.md", "text": "b"}]}}, "static_sections"),
            ({"catalog": {"locked_source": "static"}}, "locked_source"),
            ({"i18n": {"fingerprint": "both"}}, "fingerprint"),
            ({"hygiene_gate": {"command": "tools/x.py"}}, "hygiene_gate.command")):
        installed.config(**bad)
        r = installed.tool("gen_catalog.py")
        assert r.returncode == 2 and word in r.stderr and "Traceback" not in r.stderr, (bad, r.stderr)
        installed.config(catalog={}, coverage={}, i18n={}, hygiene_gate={"enabled": True})


# ---------------- drift ----------------

def test_w2_drift_cell_ref_to_other_folder_is_cross_folder_by_default(installed):
    installed.write("orders/test_o.py", "def test_a():\n    pass\n")
    installed.write("billing/test_x.py", "def test_y():\n    pass\n")
    installed.coverage("billing", ["| 帳務 | `test_x.py::test_y` | ✅ |"])
    installed.coverage("orders", ["| 建立 | `test_o.py::test_a` | ✅ |", "| 帳務指路 | `test_x.py::test_y` | ✅ |"])
    r = installed.tool("drift_check.py", "all")
    assert r.returncode == 0 and "ghosts=0" in r.stdout, r.stdout
    installed.config(coverage={"cell_ref_cross_folder_exempt": False})
    r = installed.tool("drift_check.py", "all")
    assert r.returncode == 1 and "ghost  (doc has, code missing): test_x.py::test_y" in r.stdout, r.stdout


def test_w2_drift_folder_set_configurable(installed):
    installed.write("helpers/test_assets.py", "ASSETS = 1\n")
    installed.write("test_root.py", "def test_r():\n    pass\n")
    installed.write("orders/test_o.py", "def test_a():\n    pass\n")
    installed.coverage("orders", ["| 建立 | `test_o.py::test_a` | ✅ |"])
    r = installed.tool("drift_check.py", "all")
    assert "folders checked=2" in r.stdout and "./" in r.stdout, r.stdout   # 預設：含根、略過 helpers
    installed.config(coverage={"skip_dirs": ["tools", "reports", "_reports", "outputs", "node_modules"],
                               "include_root": False})
    r = installed.tool("drift_check.py", "all")
    assert r.returncode == 0 and "folders checked=2" in r.stdout and "./" not in r.stdout, r.stdout
    assert installed.tool("gen_catalog.py").returncode == 0
    cat = installed.read("CATALOG.md")
    assert "| `helpers/` |" in cat and "| `./` |" not in cat


def test_w2_drift_baseline_fingerprint_format(installed):
    installed.write("orders/test_o.py", "def test_a():\n    pass\n\n\ndef test_b():\n    pass\n")
    installed.coverage("orders", ["| 建立 | `test_o.py::test_a` | ✅ |"])
    r = installed.tool("drift_check.py", "all", "--write-baseline", "--why", "初始存量")
    assert r.returncode == 0, r.stdout
    data = json.loads(installed.read("_reports/drift-baseline.json"))
    assert data["fingerprints"] == ["orders|orphan|test_o.py::test_b"], data


def test_w2_drift_reads_project_style_baseline(installed):
    """既有專案寫出的 baseline（指紋＝資料夾|類型|檔::函式）plugin 照認。"""
    installed.write("orders/test_o.py", "def test_a():\n    pass\n\n\ndef test_b():\n    pass\n")
    installed.coverage("orders", ["| 建立 | `test_o.py::test_a` | ✅ |"])
    installed.write("_reports/drift-baseline.json", json.dumps({
        "generated_at": "2026-09-11 21:47", "prev_count": 1, "why": "存量", "count": 1,
        "fingerprints": ["orders|orphan|test_o.py::test_b"]}, ensure_ascii=False))
    r = installed.tool("drift_check.py", "all", "--baseline")
    assert r.returncode == 0 and "存量豁免 1 筆" in r.stdout, r.stdout


def test_w2_drift_reads_plugin_010_baseline(installed):
    """0.10 寫出的 baseline 資料夾段帶尾斜線（orders/|…），升版後存量照認、重產換成本版格式。"""
    installed.write("orders/test_o.py", "def test_a():\n    pass\n\n\ndef test_b():\n    pass\n")
    installed.coverage("orders", ["| 建立 | `test_o.py::test_a` | ✅ |"])
    installed.write("_reports/drift-baseline.json", json.dumps({
        "count": 1, "fingerprints": ["orders/|orphan|test_o.py::test_b"]}, ensure_ascii=False))
    r = installed.tool("drift_check.py", "all", "--baseline")
    assert r.returncode == 0 and "存量豁免 1 筆" in r.stdout, r.stdout
    w = installed.tool("drift_check.py", "all", "--write-baseline", "--why", "升版")
    assert w.returncode == 0 and "[轉換]" in w.stdout, w.stdout
    assert json.loads(installed.read("_reports/drift-baseline.json"))["fingerprints"] == ["orders|orphan|test_o.py::test_b"]


def test_w2_count_skip_prefix_follows_header(installed):
    """表頭文字微調（括號說明不同）仍認得是表頭、不算情境列。"""
    installed.write("orders/test_o.py", "def test_a():\n    pass\n")
    installed.write("orders/COVERAGE.md", "# orders/ 情境覆蓋\n\n| 使用情境 | 測試函式 | 覆蓋 |\n|---|---|---|\n"
                                          "| 建立 | `test_o.py::test_a` | ✅ |\n")
    assert installed.tool("gen_catalog.py").returncode == 0
    assert _row(installed.read("CATALOG.md"))[2] == "1"
