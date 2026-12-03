"""0.11.0 整合：範例參數檔開啟明確開啟才啟動的閘、新段型別檢查、scaffold 產出的參數檔帶齊。"""
import json

import pytest

from conftest import TEMPLATES, needs_bash


def _example():
    return json.loads((TEMPLATES / "qa-webwright.example.json").read_text(encoding="utf-8"))


def test_example_enables_opt_in_gates_and_new_sections():
    ex = _example()
    for sec in ("landing_gate", "early_nudge", "knowledge_gate", "report_gate", "service_registry"):
        assert ex[sec]["enabled"] is True, sec
    assert ex["env_prefix"] == "QA_" and ex["targets_dir"] == "targets"
    assert set(("ok_code", "code_field", "message_field")) <= set(ex["api"])
    assert "tests/e2e/README.md" in ex["dispatch_gate"]["required_reading"]
    assert set(("groups", "site_rules", "artifact_url")) <= set(ex["overview"])


def test_example_dispatch_forbidden_phrase_check():
    import re
    ex = _example()
    rule = [c for c in ex["dispatch_gate"]["custom_checks"] if c["label"] == "派工禁句"][0]
    rx = re.compile(rule["regex"])
    assert rx.search("【任務】測公告置頂\n【測試資料來源】選 a")
    assert not rx.search("【任務】測公告\n注意：不得寫入 DB")
    assert not rx.search("請先貼 SQL 等核可")


@pytest.mark.parametrize("sec,body,where", [
    ("landing_gate", {"enabled": "yes"}, "landing_gate.enabled"),
    ("report_gate", {"enabled": True, "agent_regex": 3}, "report_gate.agent_regex"),
    ("service_registry", {"enabled": True, "test_url_envs": "X"}, "service_registry.test_url_envs"),
    ("api", {"code_field": 1}, "api.code_field"),
    ("env_prefix", 5, "env_prefix"),
])
def test_new_sections_type_checked(installed, sec, body, where):
    installed.config(**{sec: body})
    r = installed.tool("drift_check.py")
    assert r.returncode == 2, r.stdout + r.stderr
    assert where in (r.stdout + r.stderr)


def test_skeleton_coverage_counts_zero_rows_before_registration(tmp_path):
    """骨架 COVERAGE.md 不得自帶會被 all_rows 口徑算成情境的空表（B 側實跑發現：空鎖定表表頭被算成 1 列）。"""
    import sys
    from conftest import SKILL
    sys.path.insert(0, str(SKILL / "tools"))
    import coverage_md as cm
    import qa_config
    cfg = qa_config.load(str(tmp_path))
    (tmp_path / "mod").mkdir()
    (tmp_path / "mod" / "COVERAGE.md").write_text(cm.skeleton_text("mod", cfg, "t"), encoding="utf-8")
    assert cm.count_scenarios("mod", cfg, root=str(tmp_path)) == (0, 0, 0, 0)
    text = cm.skeleton_text("mod", cfg, "t", [("test_a.py", "test_x")])
    (tmp_path / "mod" / "COVERAGE.md").write_text(text, encoding="utf-8")
    assert cm.count_scenarios("mod", cfg, root=str(tmp_path))[0] == 1


def test_compact_table_header_not_counted_as_scenario(tmp_path):
    """表頭寫成不帶空格的 `|使用情境|測試函式|覆蓋|` 也認得是表頭：不算情境、xfail 匯集也不收表頭列。"""
    import sys
    from conftest import SKILL
    sys.path.insert(0, str(SKILL / "tools"))
    import coverage_md as cm
    import qa_config
    cfg = qa_config.load(str(tmp_path))
    (tmp_path / "mod").mkdir()
    (tmp_path / "mod" / "COVERAGE.md").write_text(
        "# mod\n\n|使用情境（白話）|測試函式|覆蓋|\n|---|---|---|\n|存檔|`test_a.py::test_x`|✅|\n\n"
        "## xfail\n\n|測試函式|標記|原因|\n|---|---|---|\n|`test_a.py::test_y`|xfail|待修|\n", encoding="utf-8")
    assert cm.count_scenarios("mod", cfg, root=str(tmp_path)) == (2, 1, 0, 0)
    text = (tmp_path / "mod" / "COVERAGE.md").read_text(encoding="utf-8")
    assert cm.xfail_rows(text, cfg) == ["|`test_a.py::test_y`|xfail|待修|"]


def test_data_row_starting_with_header_word_is_counted(tmp_path):
    """資料列的第一格剛好以表頭字開頭（「測試函式庫…」「使用情境切換…」）照算，不當成表頭丟掉。"""
    import sys
    from conftest import SKILL
    sys.path.insert(0, str(SKILL / "tools"))
    import coverage_md as cm
    import qa_config
    cfg = qa_config.load(str(tmp_path))
    (tmp_path / "mod").mkdir()
    (tmp_path / "mod" / "COVERAGE.md").write_text(
        "# mod\n\n| 使用情境（白話） | 測試函式 | 覆蓋 |\n|---|---|---|\n| 測試函式庫升級後仍可登入 | `t.py::a` | ✅ |\n"
        "| 使用情境切換時畫面不閃 | `t.py::b` | ✅ |\n| 匯出 | `t.py::c` | ❌ |\n\n"
        "## xfail\n\n| 測試函式 | 標記 | 原因 |\n|---|---|---|\n| 測試函式庫相容 | xfail | 待修 |\n", encoding="utf-8")
    assert cm.count_scenarios("mod", cfg, root=str(tmp_path)) == (4, 2, 0, 1)
    text = (tmp_path / "mod" / "COVERAGE.md").read_text(encoding="utf-8")
    assert cm.xfail_rows(text, cfg) == ["| 測試函式庫相容 | xfail | 待修 |"]


def test_header_variants_are_not_counted_as_data(tmp_path):
    """表頭字後接空白、斜線、冒號等（「使用情境 / Scenario」「測試函式：」）仍是表頭，不算進情境數。"""
    import sys
    from conftest import SKILL
    sys.path.insert(0, str(SKILL / "tools"))
    import coverage_md as cm
    import qa_config
    cfg = qa_config.load(str(tmp_path))
    (tmp_path / "mod").mkdir()
    (tmp_path / "mod" / "COVERAGE.md").write_text(
        "# mod\n\n| 使用情境 / Scenario | 測試函式 | 覆蓋 |\n|---|---|---|\n| 登入 | `t.py::a` | ✅ |\n\n"
        "## 二\n\n| 使用情境： | 測試函式 | 覆蓋 |\n|---|---|---|\n| 匯出 | `t.py::b` | ❌ |\n\n"
        "## xfail\n\n| 測試函式 Name | 標記 | 原因 |\n|---|---|---|\n| 相容 | xfail | 待修 |\n", encoding="utf-8")
    assert cm.count_scenarios("mod", cfg, root=str(tmp_path)) == (3, 1, 0, 1)
    text = (tmp_path / "mod" / "COVERAGE.md").read_text(encoding="utf-8")
    assert cm.xfail_rows(text, cfg) == ["| 相容 | xfail | 待修 |"]


_CRED_PATTERNS = [
    r"(?<![\w-])-U(?:[ \t]+|(?=[\"']))([\"']?)([^\s\"';]+)\1",
    r"(?<![\w-])-P(?:[ \t]+|(?=[\"']))([\"']?)([^\s\"';]+)\1",
    r"(?i)\b(?:user\s*id|uid|user)\s*=\s*([\"'])([^\"']+)\1",
    r"(?i)\b(?:password|pwd)\s*=\s*([\"'])([^\"']+)\1",
    r"(?i)\b(?:user|userName|uid)\s*:\s*([\"'])([^\"']+)\1",
    r"(?i)\b(?:password|pwd)\s*:\s*([\"'])([^\"']+)\1",
]


def test_shipped_scripts_have_no_credential_like_literals():
    """會被複製進專案執行的腳本若提到 DB 用戶端字樣，就不得含像帳密的字面值（行尾註解也算）：
    專案的 DB 登入守門會讀被執行腳本的內容，把範例帳號當成錯誤帳密而擋下整支工具（B 側實跑實證）。"""
    import re
    from conftest import SKILL
    db_word = re.compile(r"pymssql|pyodbc|sqlalchemy|\bmssql\b|tedious|sqlcmd|SqlConnection", re.I)
    files = list((SKILL / "tools").glob("*.py")) + list((SKILL / "templates").rglob("*.py"))
    bad = []
    for f in files:
        text = f.read_text(encoding="utf-8")
        if not db_word.search(text):
            continue
        for i, line in enumerate(text.splitlines(), 1):
            if re.match(r"^[ \t]*(#|//)", line):
                continue
            for p in _CRED_PATTERNS:
                for m in re.finditer(p, line):
                    v = m.groups()[-1]
                    if re.match(r"^[$%]", v) or re.search(r"[{}]", v):
                        continue
                    bad.append("%s:%d %s" % (f.name, i, m.group(0)))
    assert bad == [], bad


@needs_bash
def test_scaffold_config_carries_opt_in_gates(project):
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0, r.stdout + r.stderr
    cfg = json.loads((project.e2e / "qa-webwright.json").read_text(encoding="utf-8"))
    for sec in ("landing_gate", "early_nudge", "knowledge_gate", "report_gate", "service_registry"):
        assert cfg[sec]["enabled"] is True, sec
    assert "overview" in cfg
    assert (project.e2e / "qa-webwright.json").read_bytes().count(b"\r\n") == 0
