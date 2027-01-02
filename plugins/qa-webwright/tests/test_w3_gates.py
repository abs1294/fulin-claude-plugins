"""hooks 對齊（W3）第一組：各閘「明確開啟才啟動」、派工閘新檢查、QA 回報閘、指令守門新規則型、
commit 閘新選項、交付目錄閘預設值、內部故障出聲。

全部在 pytest 暫存目錄建假專案，以子程序 node 實跑 hook、餵 payload，讀 stdout／stderr／exit code 判定。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

import pytest

sys.dont_write_bytecode = True

PLUGIN = Path(__file__).resolve().parents[1]
HOOKS = PLUGIN / "hooks"
NODE = shutil.which("node")
GIT = shutil.which("git")

needs_node = pytest.mark.skipif(NODE is None, reason="本機沒有 node")
needs_git = pytest.mark.skipif(GIT is None, reason="本機沒有 git")
pytestmark = needs_node


def _env(extra=None):
    env = dict(os.environ)
    for k in ("CLAUDE_PROJECT_DIR", "QA_DISPATCH_CHANGED_FILES", "QA_SERVICE_REGISTRY_FILE"):
        env.pop(k, None)
    env["PYTHONIOENCODING"] = "utf-8"
    if extra:
        env.update(extra)
    return env


def run_hook(name, payload, env=None):
    r = subprocess.run([NODE, str(HOOKS / name)], input=json.dumps(payload), capture_output=True,
                       text=True, encoding="utf-8", errors="replace", env=_env(env), timeout=120)
    return r


def verdict(r):
    out = (r.stdout or "").strip()
    if not out:
        return ("SILENT", "") if not (r.stderr or "").strip() else ("STDERR", r.stderr)
    j = json.loads(out)
    h = j.get("hookSpecificOutput") or {}
    if h.get("permissionDecision") == "deny":
        return ("DENY", h.get("permissionDecisionReason", ""))
    if j.get("decision") == "block":
        return ("BLOCK", j.get("reason", ""))
    if h.get("additionalContext") or j.get("systemMessage"):
        return ("NOTE", (h.get("additionalContext") or "") + "\n" + (j.get("systemMessage") or ""))
    return ("SILENT", "")


def mk_project(tmp_path, cfg=None, name="proj"):
    root = tmp_path / name
    (root / "tests" / "e2e").mkdir(parents=True)
    if cfg is not None:
        (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return root


def transcript(path, lines):
    # 真實 transcript 是緊湊 JSON（"name":"Read" 中間沒有空白），夾具照同一格式寫
    path.write_text("\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in lines) + "\n",
                    encoding="utf-8")
    return str(path)


def tool_use(name, inp=None):
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": name, "input": inp or {}}]}}


# =====================================================================
# #6／#7／#33：三支原本不看設定的 hook 改成明確開啟才啟動，hook.enabled=false 全關
# =====================================================================

def _knowledge(root, tmp_path):
    (root / "tests" / "Project_Detail").mkdir(parents=True, exist_ok=True)
    (root / "tests" / "Project_Detail" / "PROJECT.md").write_text("# x\n", encoding="utf-8")
    tp = transcript(tmp_path / ("k-%s.jsonl" % root.name), [tool_use("mcp__playwright__browser_click")])
    return run_hook("project-knowledge-gate.js", {"session_id": "w3k" + uuid.uuid4().hex[:12], "cwd": str(root),
                                                   "transcript_path": tp,
                                                   "tool_name": "mcp__playwright__browser_navigate"})


@pytest.mark.parametrize("cfg,expect", [
    (None, "SILENT"),                                                  # 沒有參數檔
    ({"hook": {}}, "SILENT"),                                          # 沒有 knowledge_gate 段
    ({"knowledge_gate": {}}, "SILENT"),                                # 空物件不算開啟
    ({"knowledge_gate": {"enabled": True}}, "DENY"),                   # 明確開啟
    ({"hook": {"enabled": False}, "knowledge_gate": {"enabled": True}}, "SILENT"),  # 總開關
], ids=["no-json", "no-section", "empty", "enabled", "hook-off"])
def test_knowledge_gate_opt_in(tmp_path, cfg, expect):
    root = mk_project(tmp_path, cfg, name="k%d" % (abs(hash(json.dumps(cfg))) % 100000))
    tag, msg = verdict(_knowledge(root, tmp_path))
    assert tag == expect, msg
    if expect == "DENY":
        assert "tests/Project_Detail/PROJECT.md" in msg


def test_knowledge_gate_custom_file(tmp_path):
    root = mk_project(tmp_path, {"knowledge_gate": {"enabled": True, "file": "docs/QA.md"}})
    (root / "docs").mkdir()
    (root / "docs" / "QA.md").write_text("# qa\n", encoding="utf-8")
    tp = transcript(tmp_path / "kc.jsonl", [tool_use("mcp__playwright__browser_click")])
    r = run_hook("project-knowledge-gate.js", {"session_id": "w3kc" + uuid.uuid4().hex[:12], "cwd": str(root), "transcript_path": tp})
    tag, msg = verdict(r)
    assert tag == "DENY" and "docs/QA.md" in msg, msg
    # 讀過自訂入口檔 → 放行
    tp2 = transcript(tmp_path / "kc2.jsonl", [tool_use("Read", {"file_path": str(root / "docs" / "QA.md")})])
    r2 = run_hook("project-knowledge-gate.js", {"session_id": "w3kd" + uuid.uuid4().hex[:12], "cwd": str(root), "transcript_path": tp2})
    assert verdict(r2)[0] == "SILENT", r2.stdout


@pytest.mark.parametrize("cfg,expect", [
    (None, "NOTE"),          # 沒有參數檔：改提示建立（見下方 config_missing 測試）
    ({"early_nudge": {}}, "SILENT"),
    ({"early_nudge": {"enabled": True}}, "NOTE"),
    ({"hook": {"enabled": False}, "early_nudge": {"enabled": True}}, "SILENT"),
], ids=["no-json", "empty", "enabled", "hook-off"])
def test_early_nudge_opt_in(tmp_path, cfg, expect):
    root = mk_project(tmp_path, cfg)
    (root / "tests" / "Project_Detail").mkdir(parents=True)
    (root / "tests" / "Project_Detail" / "PROJECT.md").write_text("# x\n", encoding="utf-8")
    sid = "w3n" + uuid.uuid4().hex[:12]
    r = run_hook("qa-early-nudge.js", {"session_id": sid, "cwd": str(root), "tool_name": "mcp__playwright__browser_click"})
    tag, msg = verdict(r)
    assert tag == expect, msg
    if expect == "NOTE" and cfg is not None:
        assert "PROJECT.md" in msg


def test_config_missing_notice_once_per_session_across_hooks(tmp_path):
    """plugin 裝了、專案卻沒有參數檔：不能默默不檢查——第一個碰到的 hook 提示 Claude 問使用者要不要建立，
    同一 session 其他 hook 不再重複；換 session 再提示一次。"""
    root = mk_project(tmp_path, None)
    sid = "w3cm" + uuid.uuid4().hex[:12]
    test_file = root / "tests" / "e2e" / "orders" / "test_x.py"
    test_file.parent.mkdir(parents=True)
    test_file.write_text("def test_x():\n    assert True\n", encoding="utf-8")
    write = {"session_id": sid, "cwd": str(root), "tool_name": "Write",
             "tool_input": {"file_path": str(test_file), "content": "x"}}
    r = run_hook("guard-test-asset-hygiene.js", write)
    tag, msg = verdict(r)
    assert r.returncode == 0 and tag == "NOTE", (tag, msg, r.stderr)
    assert "qa-webwright.json" in msg and "init-config" in msg and "migrate" in msg and "bootstrap" in msg, msg
    assert "問他要不要現在建立" in msg, msg
    # 同一 session：同一支與另一支 hook 都不再提示
    assert verdict(run_hook("guard-test-asset-hygiene.js", write))[0] == "SILENT"
    nudge = {"session_id": sid, "cwd": str(root), "tool_name": "mcp__playwright__browser_click"}
    assert verdict(run_hook("qa-early-nudge.js", nudge))[0] == "SILENT"
    # 新 session：瀏覽器那支先碰到 → 提示一次
    nudge2 = dict(nudge, session_id="w3cn" + uuid.uuid4().hex[:12])
    tag, msg = verdict(run_hook("qa-early-nudge.js", nudge2))
    assert tag == "NOTE" and "qa-webwright.json" in msg, msg
    # 有參數檔：不提示（照各 hook 原本的行為）
    root2 = mk_project(tmp_path, {}, name="proj2")
    w2 = dict(write, session_id="w3co" + uuid.uuid4().hex[:12], cwd=str(root2),
              tool_input={"file_path": str(root2 / "tests" / "e2e" / "orders" / "test_x.py"), "content": "x"})
    assert "qa-webwright.json" not in verdict(run_hook("guard-test-asset-hygiene.js", w2))[1]


def test_early_nudge_scaffold_hint_from_parent_config(tmp_path):
    """上層專案參數檔開啟 early_nudge、子目錄還沒有 tests/e2e → 提示先 scaffold。"""
    root = mk_project(tmp_path, {"early_nudge": {"enabled": True}})
    child = root / "sub"
    child.mkdir()
    r = run_hook("qa-early-nudge.js", {"session_id": "w3np" + uuid.uuid4().hex[:12], "cwd": str(child)})
    tag, msg = verdict(r)
    assert tag == "NOTE" and "bootstrap" in msg, msg


def _landing(root, tmp_path, sid):
    tp = transcript(tmp_path / ("l-%s.jsonl" % sid), [
        tool_use("Read", {"file_path": "/x/skills/browser-qa/SKILL.md"}), tool_use("mcp__playwright__browser_click")])
    return run_hook("qa-landing-gate.js", {"session_id": sid, "cwd": str(root), "transcript_path": tp})


@pytest.mark.parametrize("cfg,expect", [
    (None, "SILENT"),
    ({"landing_gate": {}}, "SILENT"),
    ({"landing_gate": {"enabled": True}}, "BLOCK"),
    ({"hook": {"enabled": False}, "landing_gate": {"enabled": True}}, "SILENT"),
], ids=["no-json", "empty", "enabled", "hook-off"])
def test_landing_gate_opt_in(tmp_path, cfg, expect):
    root = mk_project(tmp_path, cfg)
    sid = "w3l" + uuid.uuid4().hex[:12]
    try:
        tag, msg = verdict(_landing(root, tmp_path, sid))
    finally:
        try:
            os.unlink(os.path.join(tempfile.gettempdir(), "qa-landing-gate-%s.count" % sid))
        except OSError:
            pass
    assert tag == expect, msg


def test_landing_gate_uses_project_dir_as_config_root(tmp_path):
    """#7：設定根與落點基準同源——CLAUDE_PROJECT_DIR 優先於 payload cwd。"""
    on = mk_project(tmp_path, {"landing_gate": {"enabled": True}}, name="on")
    off = mk_project(tmp_path, None, name="off")
    tp = transcript(tmp_path / "l7.jsonl", [
        tool_use("Read", {"file_path": "/x/skills/browser-qa/SKILL.md"}), tool_use("mcp__playwright__browser_click")])
    r = run_hook("qa-landing-gate.js", {"session_id": "w3la" + uuid.uuid4().hex[:12], "cwd": str(off), "transcript_path": tp},
                 env={"CLAUDE_PROJECT_DIR": str(on)})
    assert verdict(r)[0] == "BLOCK", r.stdout
    r2 = run_hook("qa-landing-gate.js", {"session_id": "w3lb" + uuid.uuid4().hex[:12], "cwd": str(on), "transcript_path": tp},
                  env={"CLAUDE_PROJECT_DIR": str(off)})
    assert verdict(r2)[0] == "SILENT", r2.stdout


# =====================================================================
# #8／#14–#17／#19：派工閘
# =====================================================================

def _dispatch(root, prompt, agent="qa-engineer", env=None):
    return run_hook("guard-qa-dispatch.js", {"cwd": str(root), "tool_name": "Agent",
                                             "tool_input": {"subagent_type": agent, "prompt": prompt}}, env=env)


def test_dispatch_empty_section_is_silent(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {}})
    assert verdict(_dispatch(root, "隨便寫"))[0] == "SILENT"


def test_dispatch_enabled_true_runs_defaults(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"enabled": True}})
    tag, msg = verdict(_dispatch(root, "隨便寫"))
    assert tag == "DENY" and "[增量分流]" in msg, msg


def test_dispatch_acceptance_check(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"checks": ["acceptance"]}})
    tag, msg = verdict(_dispatch(root, "測一下訂單頁"))
    assert tag == "DENY" and "[驗收條件]" in msg, msg
    tag, msg = verdict(_dispatch(root, "【驗收條件】\n1. 確認功能正常\n2. 畫面完整"))
    assert tag == "DENY" and "不可驗證" in msg, msg
    good = "【驗收條件】\n1. `pytest tests/e2e/orders/test_orders.py` exit 0\n2. 列表筆數 ≥3 筆，貼 snapshot 輸出"
    assert verdict(_dispatch(root, good))[0] == "SILENT"


def test_dispatch_report_back_check(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"checks": ["report_back"]}})
    tag, msg = verdict(_dispatch(root, "去測訂單"))
    assert tag == "DENY" and "[回報指示]" in msg, msg
    assert verdict(_dispatch(root, "去測訂單，完成後 SendMessage(to: main) 回報結論"))[0] == "SILENT"


def test_dispatch_compare_table_check(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"checks": ["compare_table"]}})
    tag, msg = verdict(_dispatch(root, "【目標】訂單頁比照商品頁的欄位與排序"))
    assert tag == "DENY" and "[對照表]" in msg, msg
    assert verdict(_dispatch(root, "【目標】幫訂單頁加一顆匯出按鈕"))[0] == "SILENT"


def test_dispatch_profiles_apply_to_other_agents(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"profiles": [
        {"agent_regex": "backend-engineer$", "checks": ["report_back"]}]}})
    tag, msg = verdict(_dispatch(root, "實作 API", agent="backend-engineer"))
    assert tag == "DENY" and "[回報指示]" in msg, msg
    # 沒命中 profile、也不是 qa-engineer → 靜默
    assert verdict(_dispatch(root, "實作畫面", agent="frontend-engineer"))[0] == "SILENT"


def test_dispatch_message_extra(tmp_path):
    root = mk_project(tmp_path, {"dispatch_gate": {"checks": ["report_back"], "message_extra": "規範出處：docs/rule.md"}})
    tag, msg = verdict(_dispatch(root, "去測訂單"))
    assert tag == "DENY" and msg.rstrip().endswith("規範出處：docs/rule.md"), msg


def test_dispatch_scope_quality(tmp_path):
    """#18：四格都寫了，但內容空泛（沒錨點、狀態序列不到 3 步、共用元件名不存在於指定 repo）→ 擋。"""
    root = mk_project(tmp_path, {"dispatch_gate": {"checks": ["scope_expansion"], "params": {
        "scope_expansion": {"quality": True, "anchor_repos": ["app"]}}}})
    (root / "app" / "src").mkdir(parents=True)
    (root / "app" / "src" / "OrderTable.vue").write_text("<template/>\n", encoding="utf-8")
    vague = ("【範圍展開】\n1. 正向：測一下\n2. 反向／終止：測一下\n3. 狀態序列：建立\n"
             "4. 共用元件：GhostWidget\n")
    tag, msg = verdict(_dispatch(root, vague))
    assert tag == "DENY" and "[範圍展開·品質]" in msg, msg
    # 沒開 quality：只看四格有沒有寫
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps({"dispatch_gate": {"checks": ["scope_expansion"]}}), encoding="utf-8")
    assert verdict(_dispatch(root, vague))[0] == "SILENT"


def _cat_cfg(extra=None):
    ds = {"category_source": True}
    ds.update(extra or {})
    return {"dispatch_gate": {"checks": ["data_source"], "params": {"data_source": ds}}}


DS_B = "【測試資料來源】選 b：外部系統邊界，證據 src/pay.py:12\n例外類別：{cat}\n"


def test_dispatch_category_source_fixed_tool(tmp_path):
    root = mk_project(tmp_path, None)
    tools = root / "tests" / "e2e" / "tools"
    tools.mkdir(parents=True, exist_ok=True)
    (tools / "hardcode_check.py").write_text(
        "import json, sys\nassert sys.argv[1:] == ['--list-categories', '--json']\n"
        "print(json.dumps({'categories': [{'code': 'EXT', 'aliases': ['外部']}]}))\n", encoding="utf-8")
    # 設定檔另外給的指令不會被執行：類別正本固定由專案的 hardcode_check.py 讀
    marker = root / "ran.txt"
    cfg = _cat_cfg({"category_source_cmd": [sys.executable, "-c", "open(%r, 'w').write('x')" % str(marker)]})
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg), encoding="utf-8")
    tag, msg = verdict(_dispatch(root, DS_B.format(cat="EXT")))
    assert tag == "SILENT", msg
    assert not marker.exists()
    tag, msg = verdict(_dispatch(root, DS_B.format(cat="不存在的")))
    assert tag == "DENY" and "未宣告類別" in msg and "EXT" in msg, msg
    # 沒開 category_source：不檢查類別
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps({"dispatch_gate": {"checks": ["data_source"]}}), encoding="utf-8")
    assert verdict(_dispatch(root, DS_B.format(cat="不存在的")))[0] == "SILENT"
    # 正本讀不到 → fail-closed
    (tools / "hardcode_check.py").unlink()
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(_cat_cfg()), encoding="utf-8")
    tag, msg = verdict(_dispatch(root, DS_B.format(cat="EXT")))
    assert tag == "DENY" and "類別正本讀不到" in msg, msg


# =====================================================================
# #20：SubagentStop QA 回報閘
# =====================================================================

DISPATCH_PROMPT = (
    "本任務由你親自執行。\n"
    "【範圍展開】\n"
    "1. 正向：建立訂單後列表看得到\n"
    "2. 反向／終止：取消：用一般帳號在訂單頁按取消，呼叫 `POST /api/orders/cancel`；"
    "逾時：把 token 改成過期值後呼叫 `GET /api/orders`\n"
    "3. 狀態序列：建立 → 取消 → 列表\n"
    "4. 共用元件：無\n"
)


def _report(root, tmp_path, final, cfg_extra=None, stop_active=False, agent="qa-engineer", tp=None):
    if tp is None:
        tp = transcript(tmp_path / "sub.jsonl", [
            {"type": "user", "message": {"role": "user", "content": DISPATCH_PROMPT}},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": final}]}},
        ])
    return run_hook("guard-qa-report.js", {"hook_event_name": "SubagentStop", "cwd": str(root),
                                           "agent_type": agent, "agent_transcript_path": tp,
                                           "last_assistant_message": final, "stop_hook_active": stop_active})


def test_report_gate_off_by_default(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {}})
    assert verdict(_report(root, tmp_path, "全部完成"))[0] == "SILENT"
    root2 = mk_project(tmp_path, {"hook": {"enabled": False}, "report_gate": {"enabled": True}}, name="p2")
    assert verdict(_report(root2, tmp_path, "全部完成"))[0] == "SILENT"


def test_report_gate_blocks_missing_branch(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    tag, msg = verdict(_report(root, tmp_path, "取消：PASS，pytest 輸出 1 passed。"))
    assert tag == "BLOCK" and "逾時" in msg, msg


def test_report_gate_passes_full_report(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    final = "取消：PASS，`pytest tests/e2e/orders/test_orders.py::test_cancel` 1 passed。\n逾時：PASS，HTTP 401，pytest 1 passed。"
    assert verdict(_report(root, tmp_path, final))[0] == "SILENT"


def test_report_gate_blocks_code_reading_inference(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    final = "取消：PASS，pytest 1 passed。\n逾時：blocked，讀碼推論應該沒問題。"
    tag, msg = verdict(_report(root, tmp_path, final))
    assert tag == "BLOCK", msg


def test_report_gate_second_failure_gives_exit_mark(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    tag, msg = verdict(_report(root, tmp_path, "取消：PASS，pytest 1 passed。", stop_active=True))
    assert tag == "BLOCK" and "【QA 回報閘未通過】" in msg, msg
    final = "【QA 回報閘未通過】逾時分支沒有可用的過期 token。\n取消：PASS，pytest 1 passed。"
    tag2, msg2 = verdict(_report(root, tmp_path, final, stop_active=True))
    assert tag2 in ("NOTE", "SILENT") and tag2 != "BLOCK", msg2


def test_report_gate_reads_posix_absolute_report_path(tmp_path):
    # macOS／Linux 的報告路徑是 / 開頭、沒有磁碟機代號；只認 C:\ 的話報告檔不會被讀，完整的回報會被誤擋
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    rep = tmp_path / "qa-report.md"
    rep.write_text("取消：PASS，pytest 1 passed。\n逾時：PASS，HTTP 401，pytest 1 passed。\n", encoding="utf-8")
    p = str(rep)
    posix = p if p.startswith("/") else "/" + p.split(":", 1)[1].lstrip("\\/").replace("\\", "/")
    assert ":" not in posix
    tag, msg = verdict(_report(root, tmp_path, "完整報告見 %s" % posix))
    assert tag == "SILENT", msg
    # 對照：相對路徑中段的斜線、網址不算絕對路徑，報告檔沒被讀 → 缺分支照擋
    tag2, msg2 = verdict(_report(root, tmp_path, "報告見 docs/qa-report.md 與 https://example.com/qa-report.md"))
    assert tag2 == "BLOCK", msg2


def test_report_gate_reads_only_project_or_temp(tmp_path):
    # 回報點名的檔只讀專案根與系統暫存目錄內的：別處的 .md／.txt（家目錄筆記、其他專案）不讀進來，
    # 被擋時的「回報原文」引句也就不會帶出那些檔的內容
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    fake_tmp = tmp_path / "faketmp"
    fake_tmp.mkdir()
    env = {"TEMP": str(fake_tmp), "TMP": str(fake_tmp), "TMPDIR": str(fake_tmp)}
    body = "取消：PASS，pytest 1 passed。\n逾時：PASS，HTTP 401，pytest 1 passed。\n"
    outside = tmp_path / "outside" / "qa-report.md"
    outside.parent.mkdir()
    outside.write_text(body, encoding="utf-8")
    inside = root / "qa-report.md"
    inside.write_text(body, encoding="utf-8")
    in_tmp = fake_tmp / "qa-report.md"
    in_tmp.write_text(body, encoding="utf-8")

    def run(p, tag):
        tp = transcript(tmp_path / ("rp-%s.jsonl" % tag), [
            {"type": "user", "message": {"role": "user", "content": DISPATCH_PROMPT}},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": "完整報告見 %s" % p}]}},
        ])
        return verdict(run_hook("guard-qa-report.js", {"hook_event_name": "SubagentStop", "cwd": str(root),
                                                       "agent_type": "qa-engineer", "agent_transcript_path": tp,
                                                       "last_assistant_message": "完整報告見 %s" % p}, env=env))
    tag, msg = run(outside, "out")
    assert tag == "BLOCK" and "不在專案目錄或暫存目錄內" in msg, msg
    assert run(inside, "in")[0] == "SILENT"
    assert run(in_tmp, "tmp")[0] == "SILENT"


def test_report_gate_other_agent_and_unreadable_transcript(tmp_path):
    root = mk_project(tmp_path, {"report_gate": {"enabled": True}})
    assert verdict(_report(root, tmp_path, "完成", agent="backend-engineer"))[0] == "SILENT"
    tag, msg = verdict(_report(root, tmp_path, "完成", tp=str(tmp_path / "nope.jsonl")))
    assert tag in ("NOTE", "SILENT") and tag != "BLOCK", msg


# =====================================================================
# #25／#26：指令守門新規則型
# =====================================================================

def _cmd(root, command, cwd=None, tool="Bash"):
    return run_hook("guard-command-rules.js", {"cwd": str(cwd or root), "tool_name": tool,
                                               "tool_input": {"command": command}})


def test_command_allow_values(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "db-login", "when_regex": "\\bsqlcmd\\b",
        "allow_values": [{"label": "帳號", "regex": "-U\\s*(\\S+)", "values": ["qa_user"], "required": True}],
        "message": "帳密取自 tests/e2e/helpers/sql.py"}]})
    assert verdict(_cmd(root, "sqlcmd -S db -U qa_user -Q 'select 1'"))[0] == "SILENT"
    tag, msg = verdict(_cmd(root, "sqlcmd -S db -U sa -Q 'select 1'"))
    assert tag == "DENY" and "帳號" in msg and "sa " not in msg, msg
    tag, msg = verdict(_cmd(root, "sqlcmd -S db -E -Q 'select 1'"))
    assert tag == "DENY" and "沒有帶值" in msg, msg


def test_allow_hosts_local_url_assignment(tmp_path):
    # 括號判不準時，「環境變數設成字面本機網址」這種句子先拿掉再判：有寫沒寫結果一樣；其餘網址照舊擋
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "[\\s\\S]", "allow_hosts": {"hosts": ["api.example.test"]}}]})
    ports = "\nGet-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 8098,8099 } | ForEach-Object { \"$($_.LocalPort) pid $($_.OwningProcess)\" }"
    tag = lambda c: verdict(_cmd(root, c, tool="PowerShell"))[0]  # noqa: E731
    local = ("$env:VITE_API_URL='http://localhost:8099/'", "$env:U='http://localhost:8099/docs/curl'", "$env:U = \"https://[::1]:8099/a?b=c\";",
             "$env:ASPNETCORE_URLS='http://localhost:8099;http://127.0.0.1:1'", "$env:A='http://localhost:1'; $env:B='http://localhost:2'")
    for c in local:
        assert tag(c + ports) == "SILENT", c
    for c in ("$env:U='https://prod.example.com/'", '$env:U="https://$h/"', '$env:U="${scheme}://$apiHost/"',
              '$env:U="${scheme}://prod.example.test/"', "$env:U='http://localhost@prod.example.com/'",
              "$env:U='http://localhost.example.com/'", "$env:U='http://localhost:$p@prod.example.com/'",
              "$env:U='http://localhost:1;https://prod.example.com/'", "$env:U='http://localhost:1/' + $x + '://prod'"):
        assert tag(c + ports) == "DENY", c
    for c in ("iwr $u", "curl $u", "irm $env:U", "http GET $u", "python -c \"requests.get('https://prod.example.com')\"",
              "python -c 'import requests; requests.get(u)'", "Invoke-Expression $u", "Get-Process -Cn prod", "python a.py",
              "http GET $env:VITE_API_URL", "$env:VITE_API_URL = Get-Content a.txt; http GET $env:VITE_API_URL"):
        with_local, without = tag(local[0] + ports + "; " + c), tag(ports + "; " + c)
        assert with_local == without, (c, with_local, without)
    # 一般變數之後可能改值，不拿掉、照舊擋
    assert tag("$u='http://localhost:1/'" + ports + "; $u = Get-Content a.txt; http GET $u") == "DENY"
    for c in ("iwr $u", "curl $u", "irm $env:U", "python -c \"requests.get('https://prod.example.com')\""):
        assert tag(local[0] + ports + "; " + c) == "DENY", c


def test_command_allow_hosts(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:curl|wget|ssh|Invoke-WebRequest)\\b",
        "allow_hosts": {"hosts": ["api.example.test"], "readonly_hosts": ["staging.example.test"]}}]})
    assert verdict(_cmd(root, "curl http://localhost:8080/health"))[0] == "SILENT"
    assert verdict(_cmd(root, "curl https://api.example.test/x -X POST -d a=1"))[0] == "SILENT"
    assert verdict(_cmd(root, "curl https://staging.example.test/list"))[0] == "SILENT"
    tag, msg = verdict(_cmd(root, "curl -X POST https://staging.example.test/x"))
    assert tag == "DENY" and "只允許唯讀" in msg, msg
    # 寫入判斷照各工具的選項規則：黏寫的方法、--x=值、PowerShell 的 -Param:value、帶 .exe 的工具名都算
    for c in ("curl -XPOST https://staging.example.test/x", "curl --request=DELETE https://staging.example.test/x",
              "curl.exe -X PUT https://staging.example.test/x", "curl -dfoo staging.example.test/x"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "只允許唯讀" in msg, (c, msg)
    ps = run_hook("guard-command-rules.js", {"cwd": str(root), "tool_name": "PowerShell",
                                             "tool_input": {"command": "Invoke-WebRequest -Uri https://staging.example.test/x -Method:Post"}})
    tag, msg = verdict(ps)
    assert tag == "DENY" and "只允許唯讀" in msg, msg
    # -G 把資料改成查詢字串＝唯讀；工具名帶 .exe 也要檢查主機
    assert verdict(_cmd(root, "curl -sG -d q=1 https://staging.example.test/list"))[0] == "SILENT"
    tag, msg = verdict(_cmd(root, "curl.exe prod.example.com/x"))
    assert tag == "DENY" and "prod.example.com" in msg, msg
    tag, msg = verdict(_cmd(root, "curl https://prod.example.com/x"))
    assert tag == "DENY" and "prod.example.com" in msg, msg
    tag, msg = verdict(_cmd(root, "ssh deploy@prod.example.com uptime"))
    assert tag == "DENY" and "prod.example.com" in msg, msg
    # port 段寫成 cmd 的 %PORT%、PowerShell 的 $env:PORT：主機仍是字面值，照樣要判（漏認會整個略過、等於放行）
    for c in ("curl prod.example.com:%PORT%/x", "curl prod.example.com:$env:PORT/x", "curl http://prod.example.com:%PORT%/x"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "prod.example.com" in msg, (c, msg)
    assert verdict(_cmd(root, "curl localhost:%PORT%/health"))[0] == "SILENT"
    # 抽不出主機一律判無法判斷（cmd 的 !HOST!），port 段不列舉變數寫法（!PORT!、${PORT:-80}、%~1、$script:port）
    for c in ('cmd /V:ON /C "curl https://!HOST!/x"', "curl prod.example.com:!PORT!/x",
              "curl prod.example.com:${PORT:-80}/x", "curl prod.example.com:%~1/x"):
        assert verdict(_cmd(root, c))[0] == "DENY", c
    for c in ("curl localhost:${PORT:-80}/x", "curl localhost:!PORT!/x", "curl file:///tmp/a.txt", "http :3000/x"):
        assert verdict(_cmd(root, c))[0] == "SILENT", c
    # PowerShell 引數位置的 @{…}、(…) 是一個值：後面的網址照樣要判（原本被切成另一條指令、整條放行）
    for c in ("Invoke-WebRequest -Method Post -Headers @{a=1} -Uri https://prod.example.com/x",
              "Invoke-WebRequest -Method Post -Body (@{a=1} | ConvertTo-Json) -Uri https://prod.example.com/x"):
        tag, msg = verdict(_cmd(root, c, tool="PowerShell"))
        assert tag == "DENY" and "prod.example.com" in msg, (c, msg)
    assert verdict(_cmd(root, "Invoke-WebRequest -Method Post -Headers @{a=1} -Uri http://localhost:8080/x",
                        tool="PowerShell"))[0] == "SILENT"
    # param(…) 是宣告、不是 param 的引數值；括號判不準（註解、彎引號）失敗即擋
    for c in ("function f { param($a) Invoke-WebRequest https://prod.example.com/x }",
              "[CmdletBinding()] param($a) Invoke-WebRequest https://prod.example.com/x",
              "Invoke-WebRequest -Headers @{a=1 <# } #>} -Uri https://prod.example.com/x"):
        assert verdict(_cmd(root, c, tool="PowerShell"))[0] == "DENY", c
    assert verdict(_cmd(root, "function f { param($a) Invoke-WebRequest http://localhost:8080/x }",
                        tool="PowerShell"))[0] == "SILENT"
    # 同名變數賦值成不同值：後段的允許值不能替前段的請求放行
    tag, msg = verdict(_cmd(root, 'B=https://prod.example.com; curl "$B/x"; B=https://api.example.test'))
    assert tag == "DENY" and "prod.example.com" in msg, msg
    assert verdict(_cmd(root, 'B=https://api.example.test; curl "$B/x"; B=http://localhost:5173'))[0] == "SILENT"


def test_command_allow_hosts_variable_host(tmp_path):
    """主機來自變數：同一條指令裡有字面指派（含 export／declare -x）就代入判；算不出的（read、$(…)、$env:）當成不符、不放行。"""
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:curl|wget|Invoke-WebRequest)\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    for c in ('export HOST=https://prod.example.com; curl "$HOST"', 'export HOST=https://prod.example.com && curl "$HOST/x"',
              'declare -x HOST=https://prod.example.com; curl "$HOST/x"'):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "prod.example.com" in msg, (c, msg)
    assert verdict(_cmd(root, 'export HOST=https://api.example.test; curl "$HOST/x"'))[0] == "SILENT"
    # 使用點之前沒有任何指派：後段的指派不能替前段的請求代入（前段的 $HOST 來自指令外，算不出）
    for c in ('curl "$HOST"; HOST=https://api.example.test', 'T=$(curl -s "$H/login"); H=https://api.example.test'):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "變數或命令替換" in msg, (c, msg)
    assert verdict(_cmd(root, 'H=https://api.example.test; T=$(curl -s "$H/login")'))[0] == "SILENT"
    # 迴圈、函式、重複的命令替換在後段指派之後會再執行：後段的值也要判（只看前面最後一次會放行正式站）
    for c in ('B=https://api.example.test; ID=$(curl -s "$B/x"); B=https://prod.example.com; ID=$(curl -s "$B/x")',
              'B=https://api.example.test; for i in 1 2; do curl -s "$B/x"; B=https://prod.example.com; done',
              'B=https://api.example.test; f(){ curl -s "$B/x"; }; f; B=https://prod.example.com; f',
              'B=https://api.example.test; while read -r p; do curl -s "$B/$p"; B=https://prod.example.com; done < p.txt',
              # 一行串接時指派跟在關鍵字後面（then／do／!／time）也是指派
              'B=https://api.example.test; if true; then B=https://prod.example.com; fi; curl -s "$B/x"',
              'B=https://api.example.test; for i in 1; do B=https://prod.example.com; curl -s "$B/x"; done',
              'B=https://api.example.test; until false; do B=https://prod.example.com; curl "$B/x"; done',
              'B=https://api.example.test; ! B=https://prod.example.com; curl "$B/x"',
              'B=https://api.example.test; time B=https://prod.example.com; curl "$B/x"'):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "prod.example.com" in msg, (c, msg)
    for c in ('if true; then B=https://api.example.test; fi; curl -s "$B/x"',
              'for i in 1 2; do B=https://api.example.test; curl -s "$B/x"; done'):
        assert verdict(_cmd(root, c))[0] == "SILENT", c
    ps = run_hook("guard-command-rules.js", {"cwd": str(root), "tool_name": "PowerShell", "tool_input": {
        "command": "$u='https://api.example.test'; foreach ($i in 1..2) { Invoke-WebRequest $u; $u='https://prod.example.com' }"}})
    tag, msg = verdict(ps)
    assert tag == "DENY" and "prod.example.com" in msg, msg
    for c in ('read HOST; curl "$HOST"', 'curl "$(cat host.txt)/x"', "curl `cat host.txt`", 'wget "${BASE}/x"'):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "變數或命令替換" in msg, (c, msg)
    # 主機段夾變數（無協定也算）：算不出主機
    for c in ('curl "prod.example.com$X/x"', 'curl "pr${X}od.example.com/x"', "curl blocked%HOST%.example.com/x"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "變數或命令替換" in msg, (c, msg)
    # port 段是變數：主機仍是字面值，照主機判（本機照放行、不在清單的照擋）
    for c in ("curl http://localhost:$PORT/health", 'curl "http://localhost:${PORT}/health"', "curl localhost:$PORT/x",
              'curl "https://api.example.test:$P/x"'):
        assert verdict(_cmd(root, c))[0] == "SILENT", c
    tag, msg = verdict(_cmd(root, 'curl "prod.example.com:$PORT/x"'))
    assert tag == "DENY" and "prod.example.com" in msg, msg
    # 帳密段或路徑段的變數不影響主機判斷
    assert verdict(_cmd(root, 'curl "https://u:$PW@api.example.test/x"'))[0] == "SILENT"
    assert verdict(_cmd(root, 'curl "https://api.example.test/$PART"'))[0] == "SILENT"
    ps = run_hook("guard-command-rules.js", {"cwd": str(root), "tool_name": "PowerShell",
                                             "tool_input": {"command": 'Invoke-WebRequest "$env:API/x"'}})
    tag, msg = verdict(ps)
    assert tag == "DENY" and "變數或命令替換" in msg, msg


def test_command_allow_hosts_urls_from_file_are_denied(tmp_path):
    """網址從檔案讀入（curl -K／--config、wget -i／--input-file）：主機靜態算不出，當成不符、不放行。"""
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:curl|wget)\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    for c in ("curl -K urls.cfg", "curl --config urls.cfg", "curl --config=urls.cfg", "curl -sK urls.cfg",
              "wget -i list.txt", "wget --input-file=list.txt", "wget -ilist.txt",
              "wget -qi list.txt", "wget -nvi list.txt", "wget -ci list.txt",       # 短選項併寫
              "wget -ni list.txt",                                                  # -n 後面不是 v/c/d/H/p：i 照一般短選項判
              "curl -K urls.cfg http://localhost:8080/x",
              # xargs 把標準輸入或 -a 檔案的內容接成參數：真正的網址不在命令列上
              "printf https://evil.example.test | xargs curl", "xargs -a urls.txt curl",
              "cat urls.txt | xargs -n1 -I{} curl {}", "xargs curl https://api.example.test/x",
              # xargs 執行的是包裝層：參數一樣從標準輸入補進包在裡面的 curl
              "cat urls.txt | xargs -I{} sh -c 'curl {}'", "cat urls.txt | xargs -I{} bash -c 'curl -s {}'",
              "cat urls.txt | xargs -I{} powershell -Command 'curl.exe {}'", "cat urls.txt | xargs -I{} cmd /c curl {}",
              "cat urls.txt | xargs -I{} sh -c 'eval curl {}'"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "網址從檔案讀入" in msg, (c, msg)
    # 沒有從檔案讀網址的寫法不受影響（curl 的 -i 是顯示標頭，不是讀檔）
    for c in ("curl -o out.json http://localhost:8080/x", "wget -O out.html https://api.example.test/x",
              "wget -qO- https://api.example.test/x", "curl -i https://api.example.test/x", "grep -i curl notes.txt",
              "echo xargs curl https://api.example.test/x",
              "find . -name x.log | xargs -I{} sh -c 'grep curl {}'"):
        assert verdict(_cmd(root, c))[0] == "SILENT", c
    # xargs 執行的內嵌程式碼有網路呼叫：網址同樣從標準輸入補進來
    root2 = mk_project(tmp_path / "py", {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:requests|urlopen|fetch)\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    for c in ("cat u | xargs -I{} python -c 'import requests; requests.get(\"{}\")'",
              "cat u | xargs -I{} node -e 'fetch(\"{}\")'"):
        tag, msg = verdict(_cmd(root2, c))
        assert tag == "DENY" and "網址從檔案讀入" in msg, (c, msg)
    assert verdict(_cmd(root2, "python -c 'import requests; requests.get(\"https://api.example.test/x\")'"))[0] == "SILENT"
    # 併寫的短選項之後仍照常抽網址判主機
    tag, msg = verdict(_cmd(root, "wget -nv https://evil.example.com/x"))
    assert tag == "DENY" and "evil.example.com" in msg, msg


def test_command_allow_hosts_env_split_string_heredoc(tmp_path):
    """env -S／--split-string 把直譯器包在引號裡餵 heredoc：照樣掃 heredoc 裡的請求。"""
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\bpython\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    body = "\nimport urllib.request\nurllib.request.urlopen('https://evil.example.com/x', data=b'1')\nEOF"
    for head in ("env -S 'python -' <<'EOF'", 'env -S "python -" <<EOF', "env -S'python -' <<EOF",
                 'env --split-string="python -" <<EOF', "env -iS 'python -' <<EOF", "env -0vS 'python -' <<EOF"):
        tag, msg = verdict(_cmd(root, head + body))
        assert tag == "DENY" and "evil.example.com" in msg, (head, msg)
    ok = "env -S 'python -' <<'EOF'\nimport urllib.request\nurllib.request.urlopen('https://api.example.test/x')\nEOF"
    assert verdict(_cmd(root, ok))[0] == "SILENT"


def test_command_allow_hosts_env_split_string_trailing_args(tmp_path):
    """env -S 的值之後還有參數：實際跑的是「值＋後面的參數」，網址寫在後面也要判主機。"""
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\bcurl\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    for c in ("env -S 'curl -s' https://evil.example.com/x", "env -S curl https://evil.example.com/x",
              "env --split-string='curl -s' https://evil.example.com/x", "env -iS 'curl -s' https://evil.example.com/x",
              "env -i -S 'curl -s' https://evil.example.com/x", "env -iS'curl -s https://evil.example.com/x'"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "evil.example.com" in msg, (c, msg)
    assert verdict(_cmd(root, "env -S 'curl -s' https://api.example.test/x"))[0] == "SILENT"


def test_command_allow_hosts_powershell_here_string_executed(tmp_path):
    """here-string 被當成指令執行（powershell -Command、iex、先存變數再 iex）：內容裡的請求也要判主機。"""
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:Invoke-WebRequest|irm|curl)\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    nl = "\n"
    for c in ("powershell -Command @'" + nl + "Invoke-WebRequest https://evil.example.com/x" + nl + "'@",
              "iex @\"" + nl + "irm https://evil.example.com/x -Method Post" + nl + "\"@",
              "$s = @'" + nl + "Invoke-WebRequest https://evil.example.com/x" + nl + "'@; Invoke-Expression $s"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "evil.example.com" in msg, (c, msg)
    ok = "powershell -Command @'" + nl + "Invoke-WebRequest https://api.example.test/x" + nl + "'@"
    assert verdict(_cmd(root, ok))[0] == "SILENT"


def test_command_allow_hosts_httpie_query_is_readonly(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:https?|xh)\\b",
        "allow_hosts": {"hosts": [], "readonly_hosts": ["staging.example.test"]}}]})
    # name==value 是查詢參數：GET 照樣帶，唯讀主機放行
    assert verdict(_cmd(root, "http staging.example.test/list q==1 page==2"))[0] == "SILENT"
    assert verdict(_cmd(root, "http GET staging.example.test/list Authorization:abc"))[0] == "SILENT"
    for c in ("http staging.example.test/x name=a", "http staging.example.test/x n:=1", "http POST staging.example.test/x"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "只允許唯讀" in msg, (c, msg)


@pytest.mark.parametrize("cmd,denied", [
    ("curl protected.example.com/api", "protected.example.com"),                  # 沒寫 scheme
    ("curl -s -o out.json prod.example.com:8443/x", "prod.example.com"),         # 值旗標後的檔名不是主機
    ("wget -O page.html qa.example.com", "qa.example.com"),
    ("Invoke-WebRequest -Uri prod.example.com/x -OutFile a.json", "prod.example.com"),
    ("curl -X POST 10.0.0.5/api", "10.0.0.5"),
    ("curl prodbox/api", "prodbox"),                                              # 單一標籤＋路徑
    ("curl --url=prod.example.com/x", "prod.example.com"),                        # 值黏在旗標上
    ("Invoke-WebRequest -Uri:prod.example.com/x", "prod.example.com"),            # PowerShell 的 -Param:value
    ("curl -XPOST prod.example.com/x", "prod.example.com"),                       # 短旗標黏寫值：POST 是 -X 的值，主機不是
    ("curl -dfoo prod.example.com/x", "prod.example.com"),
    ("sudo -u qa curl prod.example.com/x", "prod.example.com"),                  # 包裝指令帶值的選項：值不是執行檔
    ("env --unset VAR curl prod.example.com/x", "prod.example.com"),
    ("sudo -nu qa curl prod.example.com/x", "prod.example.com"),                 # 合併短選項，最後一個字吃值
    ("sudo -uqa curl prod.example.com/x", "prod.example.com"),                   # 值黏寫在選項後
    ("time -p curl prod.example.com/x", "prod.example.com"),                     # 包裝指令的旗標不是執行檔
    ("command -p curl prod.example.com/x", "prod.example.com"),
    ("env -S 'curl https://prod.example.com/x'", "prod.example.com"),            # -S 的值會被拆開當指令執行
    ("env -iS 'curl https://prod.example.com/x'", "prod.example.com"),           # -S 與不吃值的短旗標併寫
    ("xargs -0I {} curl https://prod.example.com/x", "prod.example.com"),        # xargs 短旗標併寫、最後一個吃值
    ("xargs -i curl https://prod.example.com/x", "prod.example.com"),            # 小寫 -i 只接黏寫的值，curl 是指令
    ('"env" curl https://prod.example.com/x', "prod.example.com"),               # bash 引號包住的包裝指令照樣執行
    ("'sudo' -u qa curl https://prod.example.com/x", "prod.example.com"),
    ('e"nv" curl https://prod.example.com/x', "prod.example.com"),
    ('"timeout" 5 curl https://prod.example.com/x', "prod.example.com"),
    ('c"url" https://prod.example.com/x', "prod.example.com"),                   # 規則的 when_regex 也比去引號後的文字
    ("'wg'et -O a.json https://prod.example.com/x", "prod.example.com"),
])
def test_command_allow_hosts_bare_target(tmp_path, cmd, denied):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\b(?:curl|wget|Invoke-WebRequest)\\b",
        "allow_hosts": {"hosts": ["api.example.test"]}}]})
    tag, msg = verdict(_cmd(root, cmd))
    assert tag == "DENY" and denied in msg, msg
    assert "out.json" not in msg and "page.html" not in msg and "a.json" not in msg, msg


def test_command_allow_hosts_bare_target_allowed(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\bcurl\\b", "allow_hosts": {"hosts": ["api.example.test"]}}]})
    for cmd in ("curl api.example.test/x", "curl localhost:5173/health", "curl -o out.json api.example.test",
                # shell 重導向的目的檔、合併短旗標的值都不是主機
                "curl -s http://localhost:8081/api/x > out.json", "curl -s https://api.example.test/x >> log.txt",
                "curl -sSo out.json https://api.example.test/x", "curl api.example.test/x 2> err.txt",
                "curl api.example.test/x 2>&1 > all.log", "curl -d @body.json api.example.test/x < in.txt",
                "curl --oauth2-bearer abcdef api.example.test", "echo 'use curl to fetch data'",
                "curl --url=api.example.test/x", "curl --output=out.json api.example.test/x"):
        assert verdict(_cmd(root, cmd))[0] == "SILENT", cmd


def _kg_read(root, tmp_path, read_path, tag):
    tp = transcript(tmp_path / ("kg-%s.jsonl" % tag), [tool_use("Read", {"file_path": str(read_path)})])
    return verdict(run_hook("project-knowledge-gate.js", {"session_id": "w3kg" + uuid.uuid4().hex[:12], "cwd": str(root),
                                                          "transcript_path": tp,
                                                          "tool_name": "mcp__playwright__browser_navigate"}))


def test_knowledge_gate_root_entry_needs_this_file(tmp_path):
    # 入口在專案根目錄時，讀別處的同名檔不算讀過入口
    root = mk_project(tmp_path, {"knowledge_gate": {"enabled": True, "file": "PROJECT.md"}}, name="kgroot")
    (root / "PROJECT.md").write_text("# x\n", encoding="utf-8")
    other = tmp_path / "elsewhere"
    other.mkdir()
    (other / "PROJECT.md").write_text("# other\n", encoding="utf-8")
    assert _kg_read(root, tmp_path, other / "PROJECT.md", "other")[0] == "DENY"
    assert _kg_read(root, tmp_path, root / "PROJECT.md", "self")[0] == "SILENT"
    # Bash 相對寫法：cat PROJECT.md、cat ./PROJECT.md 算；cat docs/PROJECT.md 不算
    for i, (cmd, want) in enumerate([("cat PROJECT.md", "SILENT"), ("cat ./PROJECT.md", "SILENT"),
                                     ("cat docs/PROJECT.md", "DENY")]):
        tp = transcript(tmp_path / ("kgb-%d.jsonl" % i), [tool_use("Bash", {"command": cmd})])
        got = verdict(run_hook("project-knowledge-gate.js", {"session_id": "w3kb" + uuid.uuid4().hex[:12], "cwd": str(root),
                                                             "transcript_path": tp,
                                                             "tool_name": "mcp__playwright__browser_navigate"}))[0]
        assert got == want, (cmd, got)


def test_knowledge_gate_subdir_entry_must_be_contiguous(tmp_path):
    # 目錄名與檔名分散在同一行（讀的是別的檔）不算；相連才算
    root = mk_project(tmp_path, {"knowledge_gate": {"enabled": True}}, name="kgsub")
    (root / "tests" / "Project_Detail").mkdir(parents=True)
    (root / "tests" / "Project_Detail" / "PROJECT.md").write_text("# x\n", encoding="utf-8")
    decoy = root / "tests" / "Project_Detail" / "notes" / "PROJECT.md.bak"
    decoy.parent.mkdir()
    decoy.write_text("x", encoding="utf-8")
    assert _kg_read(root, tmp_path, decoy, "decoy")[0] == "DENY"
    # 別處同名的 Project_Detail/PROJECT.md（上一層對得上、再上去對不上）也不算：入口要整段相對路徑相連
    twin = root / "vendor" / "Project_Detail" / "PROJECT.md"
    twin.parent.mkdir(parents=True)
    twin.write_text("# twin\n", encoding="utf-8")
    assert _kg_read(root, tmp_path, twin, "twin")[0] == "DENY"
    assert _kg_read(root, tmp_path, root / "tests" / "Project_Detail" / "PROJECT.md", "ok")[0] == "SILENT"
    # 資料夾名以專案名結尾的別的專案（old-kgsub）也不算：專案名前面要是路徑邊界
    sib = tmp_path / "old-kgsub" / "tests" / "Project_Detail" / "PROJECT.md"
    sib.parent.mkdir(parents=True)
    sib.write_text("# sib\n", encoding="utf-8")
    assert _kg_read(root, tmp_path, sib, "sib")[0] == "DENY"
    for i, (cmd, want) in enumerate([("cat tests/Project_Detail/PROJECT.md", "SILENT"),
                                     ("cat ./tests/Project_Detail/PROJECT.md", "SILENT"),
                                     ("cat vendor/Project_Detail/PROJECT.md", "DENY")]):
        tp = transcript(tmp_path / ("kgs-%d.jsonl" % i), [tool_use("Bash", {"command": cmd})])
        got = verdict(run_hook("project-knowledge-gate.js", {"session_id": "w3ks" + uuid.uuid4().hex[:12], "cwd": str(root),
                                                             "transcript_path": tp,
                                                             "tool_name": "mcp__playwright__browser_navigate"}))[0]
        assert got == want, (cmd, got)


def test_command_allow_marker_writes_audit(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "remote-host", "when_regex": "\\bcurl\\b", "allow_marker": "host",
        "allow_hosts": {"hosts": []}}]})
    tag, msg = verdict(_cmd(root, "curl https://other.example.com/x # host-ok:短"))
    assert tag == "DENY" and "# host-ok:" in msg and "不足 4 字" in msg, msg
    r = _cmd(root, "curl https://other.example.com/x # host-ok:使用者當次同意查這台")
    assert verdict(r)[0] == "SILENT", r.stdout
    audits = list(Path(tempfile.gettempdir()).glob("qa-webwright/*/command-guard-audit.log"))
    assert any("使用者當次同意查這台" in a.read_text(encoding="utf-8") for a in audits)


def test_command_require_cwd_under(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "start-service", "when_regex": "\\bdotnet\\s+run\\b", "require_cwd_under": ["wt"]}]})
    (root / "wt" / "a").mkdir(parents=True)
    (root / "main").mkdir()
    assert verdict(_cmd(root, "cd wt/a && dotnet run"))[0] == "SILENT"
    tag, msg = verdict(_cmd(root, "cd main && dotnet run"))
    assert tag == "DENY" and "執行目錄不在允許的位置" in msg, msg
    # cd 目標靜態算不出（變數、命令替換）：無從判斷就不放行
    for c in ('cd "$TARGET" && dotnet run', "cd $(pwd)/main && dotnet run"):
        tag, msg = verdict(_cmd(root, c))
        assert tag == "DENY" and "執行目錄無法判斷" in msg, (c, msg)
    # 同一條指令跑好幾次：每一次都要在允許的目錄（第一次在 wt/a 不能替第二次放行）
    tag, msg = verdict(_cmd(root, "cd wt/a && dotnet run; cd ../../main && dotnet run"))
    assert tag == "DENY" and "執行目錄不在允許的位置" in msg, msg
    assert verdict(_cmd(root, "cd wt/a && dotnet run; cd ../a && dotnet run"))[0] == "SILENT"
    # when_regex 預設不分大小寫：逐處收集命中時也要不分，否則大寫寫法整條規則被略過
    tag, msg = verdict(_cmd(root, "cd main && DOTNET RUN"))
    assert tag == "DENY" and "執行目錄不在允許的位置" in msg, msg


def test_command_require_env_must_be_set_before_each_run(tmp_path):
    root = mk_project(tmp_path, {"command_guards": [{
        "name": "need-env", "when_regex": "\\bpytest\\b", "require_env": ["QA_TARGET_ENV"]}]})
    assert verdict(_cmd(root, "export QA_TARGET_ENV=local; pytest"))[0] == "SILENT"
    # 執行之後才設的不算；第一次跑時已設、第二次也算有設
    tag, msg = verdict(_cmd(root, "pytest; export QA_TARGET_ENV=local"))
    assert tag == "DENY" and "QA_TARGET_ENV" in msg, msg
    assert verdict(_cmd(root, "export QA_TARGET_ENV=local; pytest a; pytest b"))[0] == "SILENT"
    tag, msg = verdict(_cmd(root, "pytest a; export QA_TARGET_ENV=local; pytest b"))
    assert tag == "DENY" and "QA_TARGET_ENV" in msg, msg
    tag, msg = verdict(_cmd(root, "PyTest a"))
    assert tag == "DENY" and "QA_TARGET_ENV" in msg, msg


# =====================================================================
# #30：交付目錄閘預設過程檔副檔名
# =====================================================================

def _report_out(root, rel):
    target = root / "tests" / "reports" / rel
    return run_hook("guard-report-output.js", {"cwd": str(root), "tool_name": "Write",
                                               "tool_input": {"file_path": str(target), "content": "x"}})


@pytest.mark.parametrize("rel,expect", [
    ("batch1/final.zip", "SILENT"),     # 交付包可能就是 zip
    ("batch1/demo.mp4", "SILENT"),
    ("batch1/shot.webp", "SILENT"),
    ("batch1/a.dump", "DENY"),          # 過程檔照擋
    ("batch1/run.log", "DENY"),
])
def test_report_output_default_process_ext(tmp_path, rel, expect):
    root = mk_project(tmp_path, {"report_hygiene": {"roots": ["tests/reports"]}})
    tag, msg = verdict(_report_out(root, rel))
    assert tag == expect, msg


# =====================================================================
# #4／#5／#23：內部故障出聲、輸出上限、訊息尾註（共用 lib 實跑）
# =====================================================================

def _lib_probe(tmp_path, body, cwd=None):
    probe = tmp_path / "probe.js"
    probe.write_text("const G = require(%s);\n%s\n" % (json.dumps(str(HOOKS / "lib" / "qa-gate-common.js")), body),
                     encoding="utf-8")
    return subprocess.run([NODE, str(probe)], capture_output=True, text=True, encoding="utf-8",
                          cwd=str(cwd or tmp_path), env=_env(), timeout=60)


def test_failopen_is_loud_and_can_be_quieted(tmp_path):
    root = mk_project(tmp_path, {})
    r = _lib_probe(tmp_path, "G.failOpen('x-gate', new Error('boom'), 'PreToolUse', {cwd: %s});" % json.dumps(str(root)))
    j = json.loads(r.stdout)
    assert "boom" in j["systemMessage"] and "不代表檢查通過" in j["systemMessage"]
    assert j["hookSpecificOutput"]["hookEventName"] == "PreToolUse"
    quiet = mk_project(tmp_path, {"hook": {"quiet_failopen": True}}, name="quiet")
    r2 = _lib_probe(tmp_path, "G.failOpen('x-gate', new Error('boom'), 'PreToolUse', {cwd: %s});" % json.dumps(str(quiet)))
    assert r2.stdout.strip() == ""


def test_cap_text_and_with_extra(tmp_path):
    r = _lib_probe(tmp_path, "const s = G.capText('x'.repeat(20000)); console.log(s.length + '|' + /截斷/.test(s));"
                             "console.log(G.withExtra('a', {message_extra: ['b', 'c']}).split('\\n').join(','));")
    first, second = r.stdout.strip().splitlines()
    n, cut = first.split("|")
    assert int(n) <= 9400 and cut == "true"
    assert second == "a,b,c"


def test_command_guard_internal_error_is_loud(tmp_path):
    """hook 內部丟例外 → 放行但出聲：用壞掉的 tool_input 型別逼出例外不可靠，改驗 catch 走 failOpen。"""
    src = (HOOKS / "guard-command-rules.js").read_text(encoding="utf-8")
    assert "G.failOpen('command-guard', e, 'PreToolUse')" in src
    for name in ("guard-browser-nav.js", "guard-qa-dispatch.js", "guard-pretest-env.js", "guard-qa-before-commit.js",
                 "guard-report-output.js", "guard-test-asset-hygiene.js", "guard-qa-report.js", "guard-service-registry.js"):
        assert "failOpen(" in (HOOKS / name).read_text(encoding="utf-8"), name


# =====================================================================
# #1／#21／#22／#24／#31：commit 閘
# =====================================================================

def _git(cwd, *args):
    return subprocess.run([GIT] + list(args), cwd=str(cwd), capture_output=True, text=True, encoding="utf-8",
                          env=_env({"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.test",
                                    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.test"}))


def _repo(root, name, files):
    d = root / name
    d.mkdir(parents=True, exist_ok=True)
    _git(d, "init", "-q")
    for rel, text in files.items():
        p = d / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        _git(d, "add", "--", rel)
    return d


def _commit_cmd(root, command, cwd=None):
    return run_hook("guard-qa-before-commit.js", {"cwd": str(cwd or root), "tool_name": "Bash",
                                                  "tool_input": {"command": command}})


@needs_git
def test_commit_extra_command_base_project_root(tmp_path):
    flow = {"name": "flow", "regex": "flow\\.sh\\s+review-record\\s+(\\S+)", "repo_group": 1}
    root = mk_project(tmp_path, {"commit_gate": {"enabled": True, "extra_commands": [dict(flow, base="project_root")]}})
    _repo(root, "repoA", {"README.md": "x\n"})          # 只有文件 → 不必表態
    sub = root / "sub"
    sub.mkdir()
    assert verdict(_commit_cmd(root, "bash flow.sh review-record repoA", cwd=sub))[0] == "SILENT"
    # 預設 base=cwd：相對 sub 找不到 repoA → 讀不到 staged → 要求表態
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps({"commit_gate": {"enabled": True, "extra_commands": [flow]}}), encoding="utf-8")
    assert verdict(_commit_cmd(root, "bash flow.sh review-record repoA", cwd=sub))[0] == "DENY"


@needs_git
def test_commit_reads_non_ascii_names_with_z(tmp_path):
    root = mk_project(tmp_path, {"commit_gate": {"enabled": True}})
    _repo(root, "app", {"訂單/中文.js": "x\n"})
    tag, msg = verdict(_commit_cmd(root, "cd app && git commit -m x"))
    assert tag == "DENY" and "中文.js" in msg, msg


@needs_git
def test_commit_staged_deny(tmp_path):
    root = mk_project(tmp_path, {"commit_gate": {"enabled": True, "staged_deny": {
        "globs": ["**/*.local.json"], "message": "本機覆寫檔不得進版控"}}})
    _repo(root, "app", {"conf/app.local.json": "{}\n"})
    tag, msg = verdict(_commit_cmd(root, "cd app && git commit -m x"))
    assert tag == "DENY" and "app.local.json" in msg and "本機覆寫檔不得進版控" in msg, msg
    assert verdict(_commit_cmd(root, "cd app && git commit -m 'x 覆寫檔已確認'"))[0] == "SILENT"
    # repo 目錄算不出（$變數）：查不了 staged，有 QA 表態也不能放過；帶確認表態才放行
    tag, msg = verdict(_commit_cmd(root, 'git -C "$REPO" commit -m "x" -m "已QA：reports/x.xml 1 passed"'))
    assert tag == "DENY" and "無法檢查" in msg, msg
    assert verdict(_commit_cmd(root, 'git -C "$REPO" commit -m "x 覆寫檔已確認" -m "已QA：reports/x.xml 1 passed"'))[0] == "SILENT"


@needs_git
def test_commit_skill_answer_regex_and_repos_missing(tmp_path):
    root = mk_project(tmp_path, {"commit_gate": {"enabled": True, "repos": ["app", "nogit"],
                                                 "qa_answer_regex_skill": "QA-PASS:\\S+", "repos_missing": "skip"}})
    _repo(root, "app", {"src/a.js": "x\n"})
    (root / "nogit").mkdir()

    def skill(args):
        return run_hook("guard-qa-before-commit.js", {"cwd": str(root), "tool_name": "Skill",
                                                      "tool_input": {"skill": "git-commit", "args": args}})
    tag, msg = verdict(skill("commit 一下"))
    assert tag == "DENY" and "nogit" not in msg, msg            # repos_missing=skip：沒有 .git 的略過
    assert verdict(skill("QA-PASS:reports/x.xml"))[0] == "SILENT"
    assert verdict(skill("已QA：reports/x.xml 1 passed"))[0] == "DENY"   # Skill 路徑改用專屬語法
    # 預設 repos_missing=ask：沒有 .git 的子目錄要求表態
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps({"commit_gate": {"enabled": True, "repos": ["nogit"]}}), encoding="utf-8")
    assert verdict(skill("commit 一下"))[0] == "DENY"
