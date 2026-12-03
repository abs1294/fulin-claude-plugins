"""骨架線的文件對帳：agent／SKILL／commands 的通用規則都在、互相引用的檔都存在、範本三處一致。"""
import re

import pytest

from conftest import PLUGIN, SKILL, TEMPLATES

AGENT = (PLUGIN / "agents" / "qa-engineer.md").read_text(encoding="utf-8")
SKILL_MD = (SKILL / "SKILL.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("needle", [
    "各層齊了再測、不測半套",                 # R5
    "缺格先回報、不默默縮小範圍",             # R11
    "不從派工單描述猜",                       # R8
    "已讀：<實際讀過的檔，逗號分隔>；略過：<檔（理由）>",  # R6
    "不得少報",                               # R15 逐列
    "blocked 必須附實跑證據",                 # R15 三態
    "可以不測（成本由主 Agent 裁決），但不可不報",  # R16
    "並把 audit 輸出貼進回報",                # R17
    "新坑：無",                               # R18
    "能否只靠讀程式碼確定",                   # 分流例外判準
    "第一次在專案跑：從 repo 推回環境知識",   # 環境推回
    "ACTION-REQUIRED: fill-env",
    "results.sqlite",
    "qa-flow.sh overview",
    "發佈交給主對話",
    "前景執行、一次跑完",
])
def test_agent_has_generic_rules(needle):
    assert needle in AGENT, needle


def test_agent_no_hardwired_review_first_order():
    head = AGENT.split("---", 2)[1]
    assert "code review 通過後" not in head
    assert "先實測再送審" in head


@pytest.mark.parametrize("needle", [
    "## 主 Agent 收報告時的驗收", "### 第一次在專案跑：骨架與環境推回", "不要寫**「不得寫入 DB」",
    "開畫面自我確認", "red→green→verify", "逐列、三態", "qa-flow.sh init-knowledge",
])
def test_skill_has_new_sections(needle):
    assert needle in SKILL_MD, needle


def test_skill_doc_map_lists_every_template():
    section = SKILL_MD.split("## 文件地圖", 1)[1]
    for p in TEMPLATES.rglob("*"):
        if p.is_file() and "__pycache__" not in p.parts:
            rel = p.relative_to(SKILL).as_posix()
            assert rel in section or (rel.startswith("templates/SMOKE") and p.name in section), rel


def test_dispatch_template_has_new_cells():
    m = re.search(r"<!-- qa-dispatch-template:begin -->(.*?)<!-- qa-dispatch-template:end -->", SKILL_MD, re.S)
    block = m.group(1)
    for tag in ("【背景】", "【已知的坑】", "【對照表】", "tests/e2e/README.md", "listener 證據", "不開背景 job",
                "新坑", "三態", "不暫改既有列", "至少 3 步"):
        assert tag in block, tag
    # 範例也要有新格（範例照範本填）
    ex = re.search(r"<!-- qa-dispatch-example:begin -->(.*?)<!-- qa-dispatch-example:end -->", SKILL_MD, re.S).group(1)
    for tag in ("【背景】", "【已知的坑】", "【對照表】"):
        assert tag in ex, tag


def test_stop_command_reads_smoke_json_and_has_no_ports():
    text = (PLUGIN / "commands" / "stop.md").read_text(encoding="utf-8")
    assert "SMOKE.json" in text and "smoke-stop" in text
    assert not re.search(r"\b\d{4,5}\b", text), "stop.md 不得寫死 port"
    assert "當次明講" in text


@pytest.mark.parametrize("rel,heading", [
    ("methodology/test-discipline.md", "## 7. 派工前驗環境歸屬（指揮官側，派 QA 之前）"),
    ("methodology/test-discipline.md", "## 8. 長測試的執行方式：前景、一次跑完"),
    ("methodology/test-asset-hygiene.md", "### 字典／設定類回退分支的驗法：新增測試專用列，不暫改既有列"),
    ("methodology/test-plan-design.md", "### 新增測試放哪：Page Object 約定"),
])
def test_methodology_new_sections(rel, heading):
    assert heading in (SKILL / rel).read_text(encoding="utf-8").splitlines()


@pytest.mark.parametrize("needle", ["dotnet watch run", "外層工具回報的 exit code 一律不信", "不憑父子關係判孤兒",
                                    "找不到服務執行檔時直接 **fail，不要 skip**", "-f o:65001", "templates/examples/ui_lib.example.py"])
def test_pitfalls_additions(needle):
    assert needle in (SKILL / "knowledge" / "pitfalls.md").read_text(encoding="utf-8"), needle


def test_referenced_paths_in_agent_exist():
    for rel in re.findall(r"`(templates/[\w./-]+)`", AGENT):
        assert (SKILL / rel).exists(), rel
