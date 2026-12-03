"""測試情境總覽報告：tools/coverage_overview.py ＋ qa-flow.sh overview。"""
import datetime
import json
import re

import pytest

from conftest import needs_bash


def _data(html):
    m = re.search(r"const DATA = (\[.*?\]);\n", html, re.S)
    assert m, "HTML 沒有內嵌 DATA"
    return json.loads(m.group(1).replace("<\\/", "</"))


def _seed(p):
    p.write("alpha_list/COVERAGE.md", "\n".join([
        "# alpha_list/ 情境覆蓋 （清單排序）",
        "",
        "- 站別：後台（7001）",
        "",
        "| 使用情境（白話） | 測試函式 | 覆蓋 |",
        "|---|---|---|",
        "| **置頂**的排最前 | `test_a.py::test_pin` | ✅ 完整 |",
        "| 含 \\| 直線的情境 | test_a.py::test_pipe | ⚠️ 部分（缺讀回） |",
        "| 還沒寫 | — | ❌ 未覆蓋 |",
        "| 已退役 | — | 退役 |",
        "| 帶 xfail 的 | test_a.py::test_x | xfail（鎖定） |",
        "| 混合標記 | test_a.py::test_m | 部分 ✅ |",
        "",
    ]) + "\n")
    p.write("beta_flow/COVERAGE.md", "\n".join([
        "# beta_flow/ 情境覆蓋",
        "",
        "站別：前台 7002",
        "",
        "| 使用情境 | 預期結果 | 測哪裡 | 對應測試 |",
        "|---|---|---|---|",
        "| 送出表單 | 顯示成功 | API | test_b.py::test_submit |",
        "",
        "| 情境 | 測試 | 狀態 |",
        "|---|---|---|",
        "| 三欄格式 | test_b.py::test_three | ✅ |",
        "",
    ]) + "\n")
    p.write("gamma_notable/COVERAGE.md", "# gamma_notable/ 情境覆蓋\n\n沒有情境表。\n")
    p.write("order_x/COVERAGE.md", "# order_x/ 情境覆蓋\n\n| 白話使用情境 | 測試函式 | 覆蓋 |\n|---|---|---|\n| 一條 | t.py::t | ✅ |\n")


@needs_bash
def test_overview_default_out_counts_and_rules(project):
    _seed(project)
    project.write("qa-webwright.json", json.dumps({"overview": {"site_rules": [
        {"label": "前台", "regex": "前台|7002"}, {"label": "後台", "regex": "後台|7001"}]}}, ensure_ascii=False))
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    out = project.e2e / "reports" / "coverage-overview.html"
    html = out.read_text(encoding="utf-8")
    data = {f["d"]: f for f in _data(html)}
    assert set(data) == {"alpha_list", "beta_flow", "order_x"}        # 沒有情境表的資料夾不列
    assert "gamma_notable" in r.stdout                               # 但會點名
    a = data["alpha_list"]
    assert a["e"] == "清單排序" and a["s"] == "後台" and a["g"] == "alpha"   # 沒設 groups：資料夾名第一段
    st = [(it[0], it[1], it[2]) for it in a["i"]]
    assert st == [
        ("置頂的排最前", "test_a.py::test_pin", "pass"),
        ("含 | 直線的情境", "test_a.py::test_pipe", "warn"),
        ("還沒寫", "—", "fail"),
        ("已退役", "—", "other"),
        ("帶 xfail 的", "test_a.py::test_x", "warn"),
        ("混合標記", "test_a.py::test_m", "pass"),
    ]
    b = data["beta_flow"]
    assert b["s"] == "前台"
    assert [it[:3] for it in b["i"]] == [["送出表單 → 顯示成功", "test_b.py::test_submit", "pass"],
                                         ["三欄格式", "test_b.py::test_three", "pass"]]
    # 頁面契約：KPI、篩選 chip（含不適用/退役）、stamp、文案
    assert "快照 %s" % datetime.date.today().isoformat() in html
    assert "標記是 COVERAGE.md 的覆蓋狀態，不是當次執行結果" in html
    for k in ("k-total", "k-ok", "k-warn", "k-bad", "k-other", "k-folder"):
        assert 'id="%s"' % k in html
    assert 'data-k="other"' in html and "不適用/退役" in html
    assert "prefers-color-scheme:dark" in html and 'name="viewport"' in html
    assert "<link" not in html and "<script src" not in html          # 單一自包含
    assert "資料夾 3／情境 9（已覆蓋 5、部分 2、未覆蓋 1、不適用 1）" in r.stdout


@needs_bash
def test_overview_groups_exact_longest_prefix_and_star(project):
    _seed(project)
    project.write("order_xyz/COVERAGE.md", "# order_xyz/ 情境覆蓋\n\n| 白話使用情境 | 測試函式 | 覆蓋 |\n|---|---|---|\n| 一條 | t.py::t | ✅ |\n")
    project.write("qa-webwright.json", json.dumps({"overview": {
        "title": "示範總覽",
        "groups": {"order_x": "精確組", "order_x*": "前綴組", "order_": "短前綴", "alpha": "A 組", "_c": "註解"},
        "sites": {"order_x": "後台"},
        "site_rules": [{"label": "前台", "regex": "前台|7002"}, {"label": "後台", "regex": "後台|7001"}],
        "site_both_label": "雙台",
        "out": "reports/custom.html",
        "artifact_url": "https://example.invalid/a"}}, ensure_ascii=False))
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    html = (project.e2e / "reports" / "custom.html").read_text(encoding="utf-8")
    data = {f["d"]: f for f in _data(html)}
    assert data["order_x"]["g"] == "精確組"                     # 精確名優先
    assert data["order_xyz"]["g"] == "前綴組"                   # 同長度時 * 鍵優先、且比 order_ 長
    assert data["alpha_list"]["g"] == "A 組"
    assert data["beta_flow"]["g"] == "其他"
    assert data["order_x"]["s"] == "後台"                      # 沒寫站別行 → sites 退路
    assert data["order_xyz"]["s"] == "未標"
    assert "<title>示範總覽</title>" in html
    assert "https://example.invalid/a" in r.stdout


@needs_bash
def test_overview_site_rules_both_and_no_rules(project):
    project.write("m1/COVERAGE.md", "\n".join([
        "# m1/ 情境覆蓋", "", "- 站別：前台 7002＋後台 7001", "",
        "| 白話使用情境 | 測試函式 | 覆蓋 |", "|---|---|---|", "| 一條 | t.py::t | ✅ |", ""]))
    project.write("qa-webwright.json", json.dumps({"overview": {"site_rules": [
        {"label": "前台", "regex": "前台"}, {"label": "後台", "regex": "後台"}]}}, ensure_ascii=False))
    assert project.flow("overview").returncode == 0
    d = _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))
    assert d[0]["s"] == "前台＋後台"                                 # 沒設 site_both_label 就相接
    project.write("qa-webwright.json", json.dumps({"overview": {}}))
    assert project.flow("overview").returncode == 0
    d = _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))
    assert d[0]["s"] == "前台＋後台"                                 # 沒有 site_rules：直接取站別行寫的站名
    project.write("qa-webwright.json", json.dumps({"overview": {"site_rules": [{"label": "x", "regex": "("}]}}))
    r = project.flow("overview")
    assert r.returncode == 2 and "site_rules[0].regex" in r.stderr


@needs_bash
def test_overview_out_flag_and_bad_config(project):
    _seed(project)
    r = project.flow("overview", "--out", "x/y.html")
    assert r.returncode == 0, r.stdout + r.stderr
    assert (project.e2e / "x" / "y.html").is_file()
    project.write("qa-webwright.json", json.dumps({"overview": {"groups": {"a": 1}}}))
    r = project.flow("overview")
    assert r.returncode == 2
    assert "overview.groups.a" in r.stderr


@needs_bash
def test_overview_requires_tests_dir(project):
    project.root.mkdir(parents=True, exist_ok=True)
    r = project.flow("overview")
    assert r.returncode == 1
    assert "不存在" in r.stderr


@needs_bash
def test_overview_no_coverage_at_all_errors_instead_of_empty_report(project):
    project.write("helpers/__init__.py", "")
    r = project.flow("overview")
    assert r.returncode == 1, r.stdout + r.stderr
    assert "找不到任何" in r.stderr and "QA_E2E_ROOT" in r.stderr
    assert not (project.e2e / "reports" / "coverage-overview.html").exists()


@needs_bash
def test_overview_reads_custom_coverage_header(project):
    # 專案在 coverage.header 自訂表頭：總覽照樣認得那張表
    project.write("qa-webwright.json", json.dumps({"coverage": {"header": ["Scenario", "Test", "Status"]}}))
    project.write("orders/COVERAGE.md", "# orders/ 情境覆蓋\n\n| Scenario | Test | Status |\n|---|---|---|\n"
                                       "| place order | t.py::t | ✅ |\n| cancel | — | ❌ |\n")
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    data = {f["d"]: f for f in _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))}
    assert [i[0] for i in data["orders"]["i"]] == ["place order", "cancel"], data


@needs_bash
def test_overview_follows_coverage_file_and_root(project):
    """覆蓋文件檔名讀 coverage.file；根資料夾依 coverage.include_root 收（與其他稽核工具同一份資料夾清單）。"""
    row = "| 使用情境（白話） | 測試函式 | 覆蓋 |\n|---|---|---|\n| 一條 | t.py::t | ✅ |\n"
    project.write("qa-webwright.json", json.dumps({"coverage": {"file": "SCENARIOS.md"}}))
    project.write("orders/SCENARIOS.md", "# orders/ 情境覆蓋 （訂單）\n\n" + row)
    project.write("SCENARIOS.md", "# ./ 情境覆蓋 （根）\n\n" + row)
    project.write("billing/COVERAGE.md", "# billing/ 情境覆蓋\n\n" + row)     # 不是設定的檔名：不收
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    data = {f["d"]: f for f in _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))}
    assert set(data) == {".", "orders"}, data
    assert data["orders"]["e"] == "訂單" and data["."]["e"] == "根"
    # 沒有情境表的點名也讀 coverage.file：設定檔名的檔沒表要點名，別的檔名（COVERAGE.md）不點名
    project.write("notable/SCENARIOS.md", "# notable/ 情境覆蓋\n\n沒有情境表。\n")
    r = project.flow("overview")
    assert "有 SCENARIOS.md 但沒有可解析情境表的資料夾（1）：notable" in r.stdout, r.stdout
    assert "billing" not in r.stdout, r.stdout
    project.write("qa-webwright.json", json.dumps({"coverage": {"file": "SCENARIOS.md", "include_root": False}}))
    r = project.flow("overview")
    data = {f["d"] for f in _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))}
    assert r.returncode == 0 and data == {"orders"}, (r.stdout + r.stderr, data)


def test_overview_escapes_script_close(tmp_path):
    import importlib.util
    from conftest import SKILL
    spec = importlib.util.spec_from_file_location("cov_ov", str(SKILL / "tools" / "coverage_overview.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    nasty = "</script><b> </SCRIPT> <!-- <script>"
    html = mod.render([{"d": "x", "e": "", "m": "", "s": "未標", "g": "其他",
                        "i": [[nasty, "", "pass", "✅"]]}], "T", "快照 2000-01-01", "CATALOG.md")
    data = html.split("const DATA = ", 1)[1].split(";\n", 1)[0]
    assert "<" not in data, data          # 大小寫、註解開頭都無從成形
    assert json.loads(data)[0]["i"][0][0] == nasty   # 解回來的內容不變


@needs_bash
def test_overview_defaults_when_groups_and_site_rules_unset(project):
    """沒設 groups／site_rules（別的專案第一次跑）：依資料夾名第一段分組、站別直接取「站別：」行寫的站名，並印提示。"""
    for d, site in (("order_list", "前台（7002）"), ("order_detail", "後台 http://localhost:7001"),
                    ("billing", "後台＋前台"), ("misc_x", "admin-portal:8443 / **前台**"), ("plain", "")):
        project.write("%s/COVERAGE.md" % d, "\n".join([
            "# %s/ 情境覆蓋" % d, "", "- 站別：%s" % site, "",
            "| 白話使用情境 | 測試函式 | 覆蓋 |", "|---|---|---|", "| 一條 | t.py::t | ✅ |", ""]))
    project.write("qa-webwright.json", json.dumps({"overview": {"sites": {"plain": "退路站"}}}, ensure_ascii=False))
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    d = {f["d"]: f for f in _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))}
    assert {k: v["g"] for k, v in d.items()} == {"order_list": "order", "order_detail": "order", "billing": "billing",
                                                "misc_x": "misc", "plain": "plain"}
    assert {k: v["s"] for k, v in d.items()} == {"order_list": "前台", "order_detail": "後台", "billing": "前台＋後台",
                                                "misc_x": "前台", "plain": "退路站"}
    assert "沒設 overview.groups" in r.stdout and "沒設 overview.site_rules" in r.stdout


@needs_bash
def test_overview_custom_rules_and_both_label(project):
    """自訂 site_rules：只認規則；設了 site_both_label 就用它；設了 groups 也不印提示。"""
    project.write("m1/COVERAGE.md", "\n".join([
        "# m1/ 情境覆蓋", "", "- 站別：前台＋後台", "",
        "| 白話使用情境 | 測試函式 | 覆蓋 |", "|---|---|---|", "| 一條 | t.py::t | ✅ |", ""]))
    project.write("qa-webwright.json", json.dumps({"overview": {
        "groups": {"m": "M 組"}, "site_both_label": "雙台",
        "site_rules": [{"label": "前台", "regex": "前台"}, {"label": "後台", "regex": "後台"}]}}, ensure_ascii=False))
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    d = _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))
    assert d[0]["s"] == "雙台" and d[0]["g"] == "M 組"
    assert "沒設 overview.groups" not in r.stdout and "沒設 overview.site_rules" not in r.stdout


def _overview_mod():
    import importlib.util
    from conftest import SKILL
    spec = importlib.util.spec_from_file_location("cov_ov2", str(SKILL / "tools" / "coverage_overview.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.mark.parametrize("value,expect", [
    ("前台", ["前台"]),
    ("後台 7001＋前台 7002（編輯頁）", ["前台", "後台"]),
    ("前台（7002）/ 後台（7001）", ["前台", "後台"]),
    ("前台 and 後台", ["前台", "後台"]),
    ("前台與後台", None),                                         # 「與」「及」多半是說明句：不切、整行不認
    ("前台及其後端", None),
    ("及時雨", None),
    ("前台 or 後台", ["前台", "後台"]),
    ("前台 | 後台", ["前台", "後台"]),
    ("前台・後台", ["前台", "後台"]),
    ("Customer Portal", ["Customer Portal"]),                   # 英文站名可含空白
    ("顧客自助服務入口網", None),                                # 中文 9 字：超過中文站名上限
    ("前台＋後台；跑法一律帶環境檔預設的值", None),               # 切出的中文句子片段不當站名
    ("前台 `/page-s03`、`/page-s04`", ["前台"]),                 # 反引號是路徑，不是站名
    ("admin-portal:8443 / **前台**", ["前台"]),
    ("Admin Portal v2.1", None),                                 # 含點號：當說明文字
    ("localhost:5181", None),
    ("A、B、C、D、E", None),                                     # 超過 4 個站
    ("需要兩個站都起（前台＋後台）；跑隔離堆疊時 `--base-url` 要一致。", None),
    ("前台 `/order-list`（預設正式版）、後台 `/order-admin`；API 不帶版本一律正式版。", None),
])
def test_sites_in_line_only_accepts_clean_site_lists(value, expect):
    """沒設 site_rules 時只收乾淨的短站名清單；說明文字整行不認，寧可「未標」也不切出亂標籤。"""
    assert _overview_mod().sites_in_line(value) == expect


def test_site_line_must_start_with_label_colon():
    """只認「站別：」開頭的行：標題「## 站別/頁面」、句中提到站別、「站別/頁面：」都跳過。"""
    mod = _overview_mod()
    text = "## 站別/頁面/API\n本包不分站別，見下。\n- 站別/頁面：後台\n- 站別：前台\n"
    assert mod.site_of("x", text, {}, None, None) == "前台"
    assert mod.site_of("x", "- 站別/頁面：後台\n", {}, None, None) == "未標"
    assert mod.site_line_unrecognized("- 站別：需要兩個站都起，見環境檔說明。\n")
    assert not mod.site_line_unrecognized("- 站別：前台\n")
    # 提到站別卻沒有可認的「站別：」行，也要點名（不靜默標未標）；完全沒提到就不點名
    assert mod.site_line_unrecognized("- 站別/頁面：後台\n")
    assert not mod.site_line_unrecognized("沒有寫這一項\n")


def test_site_rules_take_first_line_that_matches_a_rule():
    """設了 site_rules：前面的「站別/頁面/API」標題沒命中任何規則就往下找，不停在標題上。"""
    mod = _overview_mod()
    rules = [{"label": "前台", "regex": "前台|7002"}, {"label": "後台", "regex": "後台|7001"}]
    text = "## 站別/頁面/API\n- 站別：後台 7001\n- 站別：前台\n"
    assert mod.site_of("x", text, {}, rules, None) == "後台"
    assert mod.site_of("x", "## 站別/頁面/API\n", {"x": "前台"}, rules, None) == "前台"   # 都沒命中退回 sites


@pytest.mark.parametrize("fence", ["```", "~~~", "```md"])
def test_site_line_in_code_block_is_example_not_site(fence):
    """程式碼區塊裡的「站別：」是格式範例：有規則、沒規則兩條路都跳過，取區塊外真正的那一行；說明行不再點名。"""
    mod = _overview_mod()
    close = fence[:3]
    text = "%s\n站別：範例站\n%s\n- 站別：後台\n" % (fence, close)
    rules = [{"label": "前台", "regex": "範例站"}, {"label": "後台", "regex": "後台"}]
    assert mod.site_of("x", text, {}, None, None) == "後台"
    assert mod.site_of("x", text, {}, rules, None) == "後台"
    only_example = "%s\n站別：範例站\n%s\n" % (fence, close)
    assert mod.site_of("x", only_example, {}, None, None) == "未標"
    assert not mod.site_line_unrecognized(only_example)


B3, B4 = "`" * 3, "`" * 4


@pytest.mark.parametrize("text", [
    "    " + B3 + "\n站別：後台\n",                                         # 縮排 4 格不是圍欄
    B3 + "inline" + B3 + "\n站別：後台\n",                                  # 同一行收尾的是行內碼
    B4 + "\n" + B3 + "\n站別：範例\n" + B3 + "\n" + B4 + "\n站別：後台\n",  # 四個反引號的區塊不被內層三個關掉
    B3 + "\n~~~\n站別：範例\n" + B3 + "\n站別：後台\n",                       # 收尾要同一種字元
])
def test_site_line_fence_rules_follow_commonmark(text):
    assert _overview_mod().site_of("x", text, {}, None, None) == "後台"


@pytest.mark.parametrize("text", [B3 + "\n站別：後台\n", "說明\n" + B3 + "text\n站別：範例\n站別：後台\n"])
def test_unclosed_fence_is_named_not_guessed(text):
    """圍欄到檔尾都沒關：分不出範例與真站別，不猜——標未標並點名；有規則時照全部行比（與改動前一致）。"""
    mod = _overview_mod()
    assert mod.site_of("x", text, {}, None, None) == "未標"
    assert mod.site_line_unrecognized(text)
    assert mod.site_of("x", text, {}, [{"label": "後台", "regex": "後台"}], None) == "後台"


@pytest.mark.parametrize("line", ["**站別**：前台", "- **站別**：前台", "**站別：前台**", "> 站別：前台",
                                  "1. 站別：前台", "## 站別：前台", "　站別：前台", "- 站別：前台", "* 站別: 前台",
                                  "- [ ] 站別：前台", "- [x] 站別：前台"])
def test_site_line_accepts_markdown_decorations(line):
    """agent 常把標籤加粗、放引言、編號清單或標題：都要認得，不能靜默變「未標」。"""
    assert _overview_mod().site_of("x", line + "\n", {}, None, None) == "前台"


@needs_bash
def test_overview_names_folders_with_vague_site_line(project):
    project.write("vague/COVERAGE.md", "\n".join([
        "# vague/ 情境覆蓋", "", "- 站別：需要兩個站都起；跑法見環境檔說明。", "",
        "| 白話使用情境 | 測試函式 | 覆蓋 |", "|---|---|---|", "| 一條 | t.py::t | ✅ |", ""]))
    project.write("qa-webwright.json", json.dumps({"overview": {}}))
    r = project.flow("overview")
    assert r.returncode == 0, r.stdout + r.stderr
    d = _data((project.e2e / "reports" / "coverage-overview.html").read_text(encoding="utf-8"))
    assert d[0]["s"] == "未標"
    assert "認不出站名" in r.stdout and "vague" in r.stdout
