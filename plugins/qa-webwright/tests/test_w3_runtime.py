"""hooks 對齊（W3）第二組：寫入衛生閘的專案自有工具、服務登記簿、跑測試前環境閘（腳本鏈／工具自測豁免／
port 反查防線檔／process 目錄對應原始碼樹）。

全部在 pytest 暫存目錄建假專案，以子程序 node 實跑 hook；需要 port 上真的有 process 的案例，
在暫存目錄起一個 python http.server（測完即關）。
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest

sys.dont_write_bytecode = True

PLUGIN = Path(__file__).resolve().parents[1]
HOOKS = PLUGIN / "hooks"
INSTALLER = PLUGIN / "skills" / "browser-qa" / "lib" / "install_tools.py"
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="本機沒有 node")


def _env(extra=None):
    env = dict(os.environ)
    for k in ("CLAUDE_PROJECT_DIR", "QA_SERVICE_REGISTRY_FILE", "QA_SERVICE_REGISTRY_FAKE_NETSTAT",
              "QA_SERVICE_REGISTRY_FAKE_ALIVE", "QA_SERVICE_REGISTRY_FAKE_PROC", "BASE_URL", "MAIL_URL"):
        env.pop(k, None)
    env["PYTHONIOENCODING"] = "utf-8"
    env["QA_PYTHON"] = sys.executable
    if extra:
        env.update(extra)
    return env


def run_hook(name, payload, env=None):
    return subprocess.run([NODE, str(HOOKS / name)], input=json.dumps(payload), capture_output=True,
                          text=True, encoding="utf-8", errors="replace", env=_env(env), timeout=170)


def verdict(r):
    out = (r.stdout or "").strip()
    if r.returncode == 2:
        return ("BLOCK2", r.stderr)
    if not out:
        return ("SILENT", r.stderr) if not (r.stderr or "").strip() else ("STDERR", r.stderr)
    j = json.loads(out)
    h = j.get("hookSpecificOutput") or {}
    if h.get("permissionDecision") == "deny":
        return ("DENY", h.get("permissionDecisionReason", ""))
    if h.get("additionalContext") or j.get("systemMessage"):
        return ("NOTE", (h.get("additionalContext") or "") + "\n" + (j.get("systemMessage") or ""))
    return ("SILENT", "")


def mk_project(tmp_path, cfg, name="proj"):
    root = tmp_path / name
    (root / "tests" / "e2e").mkdir(parents=True)
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return root


# =====================================================================
# #2／#3／#5／#32：寫入衛生閘跑專案自有工具；沒驗到要出聲；輸出上限
# =====================================================================

# 專案自有工具：首行沒有 plugin 版本標記、輸出也沒有 QA-TOOL-RESULT；行為由同目錄的 mode.txt 決定
OWN_TOOL = (
    "import sys, pathlib\n"
    "here = pathlib.Path(__file__).resolve().parent\n"
    "(here / 'argv.txt').write_text(' '.join(sys.argv[1:]), encoding='utf-8')\n"
    "mode = (here / 'mode.txt').read_text(encoding='utf-8').strip() if (here / 'mode.txt').exists() else 'ok'\n"
    "if mode == 'violation':\n"
    "    print('VIOLATION orders/test_orders.py:1 ORDER_ID = 1133')\n"
    "    sys.exit(1)\n"
    "if mode == 'big':\n"
    "    for i in range(3000): print('VIOLATION line %d ' % i + 'x' * 40)\n"
    "    sys.exit(1)\n"
    "if mode == 'baseline':\n"
    "    print('baseline file broken')\n"
    "    sys.exit(2)\n"
    "if mode == 'crash':\n"
    "    raise SystemExit(5)\n"
    "if mode == 'slow':\n"
    "    import time; time.sleep(60)\n"
    "sys.exit(0)\n"
)


def hyg_project(tmp_path, tools_cfg, extra=None, name="hyg"):
    cfg = {"hygiene": dict({"tools": tools_cfg}, **(extra or {}))}
    root = mk_project(tmp_path, cfg, name=name)
    tools = root / "tests" / "e2e" / "tools"
    tools.mkdir()
    (tools / "own_check.py").write_text(OWN_TOOL, encoding="utf-8")
    (root / "tests" / "e2e" / "orders").mkdir()
    return root


def write_py(root, rel="orders/test_orders.py"):
    f = root / "tests" / "e2e" / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text("def test_x():\n    assert True\n", encoding="utf-8")
    return run_hook("guard-test-asset-hygiene.js", {"session_id": "w3h" + uuid.uuid4().hex[:10], "tool_name": "Write",
                                                     "cwd": str(root), "tool_input": {"file_path": str(f)}})


def set_mode(root, mode):
    (root / "tests" / "e2e" / "tools" / "mode.txt").write_text(mode, encoding="utf-8")


BASIC = [{"script": "own_check.py", "args": ["{target}", "--baseline"], "title": "專案自有硬編檢查",
          "fix_lines": ["改法：改由產品入口自種資料"], "reset_cmd": "{python} tools/own_check.py all --write-baseline",
          "baseline": "own-baseline.json"}]


def test_hygiene_own_tool_ok_is_silent(tmp_path):
    root = hyg_project(tmp_path, BASIC)
    tag, msg = verdict(write_py(root))
    assert tag == "SILENT", msg
    assert (root / "tests" / "e2e" / "tools" / "argv.txt").read_text(encoding="utf-8") == "orders --baseline"


def test_hygiene_own_tool_violation_blocks_with_fix_lines(tmp_path):
    root = hyg_project(tmp_path, BASIC)
    set_mode(root, "violation")
    tag, msg = verdict(write_py(root))
    assert tag == "BLOCK2", msg
    assert "專案自有硬編檢查" in msg and "ORDER_ID = 1133" in msg and "改法：改由產品入口自種資料" in msg
    assert "own_check.py all --write-baseline" in msg


def test_hygiene_root_target(tmp_path):
    root = hyg_project(tmp_path, BASIC, extra={"root_target": "all"})
    verdict(write_py(root, "test_root.py"))
    assert (root / "tests" / "e2e" / "tools" / "argv.txt").read_text(encoding="utf-8") == "all --baseline"


def test_hygiene_baseline_error_exit(tmp_path):
    root = hyg_project(tmp_path, [dict(BASIC[0], baseline_error_exit=[2])])
    set_mode(root, "baseline")
    tag, msg = verdict(write_py(root))
    assert tag == "BLOCK2" and "baseline 檔壞掉" in msg, msg


def test_hygiene_non_blocking_tool_is_note(tmp_path):
    root = hyg_project(tmp_path, [dict(BASIC[0], blocking=False)])
    set_mode(root, "violation")
    tag, msg = verdict(write_py(root))
    assert tag == "NOTE" and "ORDER_ID = 1133" in msg, msg


@pytest.mark.parametrize("mode", ["crash"])
def test_hygiene_unverified_is_loud(tmp_path, mode):
    root = hyg_project(tmp_path, BASIC)
    set_mode(root, mode)
    tag, msg = verdict(write_py(root))
    assert tag == "NOTE" and "不代表乾淨" in msg and "own_check.py" in msg, msg


def test_hygiene_missing_configured_tool_is_loud(tmp_path):
    root = hyg_project(tmp_path, BASIC + [{"script": "gone_check.py"}])
    tag, msg = verdict(write_py(root))
    assert tag == "NOTE" and "gone_check.py" in msg and "不代表乾淨" in msg, msg


def test_hygiene_unverified_rides_on_block_message(tmp_path):
    root = hyg_project(tmp_path, BASIC + [{"script": "gone_check.py"}])
    set_mode(root, "violation")
    tag, msg = verdict(write_py(root))
    assert tag == "BLOCK2" and msg.index("不代表乾淨") < msg.index("專案自有硬編檢查"), msg


def test_hygiene_output_capped(tmp_path):
    root = hyg_project(tmp_path, [dict(BASIC[0], max_lines=3000)], extra={"max_output_chars": 2000})
    set_mode(root, "big")
    tag, msg = verdict(write_py(root))
    assert tag == "BLOCK2" and len(msg.strip()) <= 2000 and "截斷" in msg, len(msg)


def test_hygiene_own_baseline_hand_edit_warns(tmp_path):
    root = hyg_project(tmp_path, BASIC)
    f = root / "tests" / "e2e" / "_reports" / "own-baseline.json"
    f.parent.mkdir(parents=True)
    f.write_text("{}", encoding="utf-8")
    r = run_hook("guard-test-asset-hygiene.js", {"session_id": "w3hb", "tool_name": "Edit", "cwd": str(root),
                                                 "tool_input": {"file_path": str(f)}})
    tag, msg = verdict(r)
    assert tag == "NOTE" and "own_check.py all --write-baseline" in msg, msg
    # 沒對照到的 baseline 檔 → 不是本閘管的
    g = f.parent / "other-baseline.json"
    g.write_text("{}", encoding="utf-8")
    r2 = run_hook("guard-test-asset-hygiene.js", {"session_id": "w3hc", "tool_name": "Edit", "cwd": str(root),
                                                  "tool_input": {"file_path": str(g)}})
    assert verdict(r2)[0] == "SILENT"


def test_hygiene_plugin_tool_crash_is_loud(tmp_path):
    """本 plugin 版工具（有版本標記）崩潰：以前靜默放行，現在要說「這次沒驗到」。"""
    root = mk_project(tmp_path, {})
    e2e = root / "tests" / "e2e"
    subprocess.run([sys.executable, str(INSTALLER), "install", str(e2e)], capture_output=True, check=True)
    hc = e2e / "tools" / "hardcode_check.py"
    head = hc.read_text(encoding="utf-8").splitlines()[0]
    hc.write_text(head + "\nraise SystemExit(5)\n", encoding="utf-8")
    # 其他工具要過：該資料夾的情境有登記
    (e2e / "orders").mkdir()
    (e2e / "orders" / "COVERAGE.md").write_text(
        "# orders/\n\n| 使用情境（白話） | 測試函式 | 覆蓋 |\n|---|---|---|\n| 建立訂單 | `test_orders.py::test_x` | ✅ |\n",
        encoding="utf-8")
    tag, msg = verdict(write_py(root))
    assert tag == "NOTE" and "hardcode_check.py" in msg and "不代表乾淨" in msg, msg


def test_drift_ghost_warning_matches_tool_behaviour(tmp_path):
    """#13：備註欄的 `檔.py::函式` 指到不存在的函式，plugin drift_check 確實判 ghost——提示文案的依據。"""
    root = mk_project(tmp_path, {})
    e2e = root / "tests" / "e2e"
    subprocess.run([sys.executable, str(INSTALLER), "install", str(e2e)], capture_output=True, check=True)
    (e2e / "orders").mkdir()
    (e2e / "orders" / "test_orders.py").write_text("def test_x():\n    assert True\n", encoding="utf-8")
    (e2e / "orders" / "COVERAGE.md").write_text(
        "# orders/\n\n| 使用情境（白話） | 測試函式 | 覆蓋 | 備註 |\n|---|---|---|---|\n"
        "| 建立訂單 | `test_orders.py::test_x` | ✅ | 另見 `test_orders.py::test_gone` |\n", encoding="utf-8")
    r = subprocess.run([sys.executable, "tools/drift_check.py", "orders"], cwd=str(e2e), capture_output=True,
                       text=True, encoding="utf-8", env=_env())
    assert "ghost" in r.stdout and "test_gone" in r.stdout, r.stdout + r.stderr
    tag, msg = verdict(write_py(root))
    assert tag == "BLOCK2" and "備註或交叉引用" in msg, msg


# =====================================================================
# #27：服務登記簿
# =====================================================================

def reg_env(tmp_path, listen, alive, procs):
    nf = tmp_path / "netstat.txt"
    nf.write_text("\n".join("%d %d" % x for x in listen), encoding="utf-8")
    pf = tmp_path / "proc.json"
    pf.write_text(json.dumps(procs), encoding="utf-8")
    return {"QA_SERVICE_REGISTRY_FILE": str(tmp_path / "registry.json"),
            "QA_SERVICE_REGISTRY_FAKE_NETSTAT": str(nf),
            "QA_SERVICE_REGISTRY_FAKE_ALIVE": ",".join(str(a) for a in alive),
            "QA_SERVICE_REGISTRY_FAKE_PROC": str(pf)}


def _now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"


def test_service_registry_off_by_default(tmp_path):
    root = mk_project(tmp_path, {"service_registry": {}})
    env = reg_env(tmp_path, [(8090, 111)], [111], {"111": {"cmdline": "dotnet run", "startedAt": _now_iso()}})
    r = run_hook("guard-service-registry.js", {"hook_event_name": "PostToolUse", "session_id": "A", "cwd": str(root),
                                               "tool_name": "Bash", "tool_input": {"command": "dotnet run --urls http://localhost:8090"}}, env)
    assert verdict(r)[0] == "SILENT"
    assert not (tmp_path / "registry.json").exists()


def test_service_registry_record_kill_and_marker(tmp_path):
    root = mk_project(tmp_path, {"service_registry": {"enabled": True, "test_url_envs": ["BASE_URL"]}})
    env = reg_env(tmp_path, [(8090, 111)], [111], {"111": {"cmdline": "dotnet run", "startedAt": _now_iso()}})
    sa, sb = "sessA" + uuid.uuid4().hex[:8], "sessB" + uuid.uuid4().hex[:8]
    r = run_hook("guard-service-registry.js", {"hook_event_name": "PostToolUse", "session_id": sa, "cwd": str(root),
                                               "tool_name": "Bash", "tool_input": {"command": "dotnet run --urls http://localhost:8090"}}, env)
    tag, msg = verdict(r)
    assert tag == "NOTE" and "8090" in msg, msg
    reg = json.loads((tmp_path / "registry.json").read_text(encoding="utf-8"))
    assert any(s["port"] == 8090 and s["session"] == sa for s in reg["services"])

    def pre(session, command):
        return run_hook("guard-service-registry.js", {"hook_event_name": "PreToolUse", "session_id": session, "cwd": str(root),
                                                      "tool_name": "Bash", "tool_input": {"command": command}}, env)
    tag, msg = verdict(pre(sb, "kill 111"))
    assert tag == "DENY" and "# kill-ok:" in msg, msg
    assert verdict(pre(sa, "kill 111"))[0] == "SILENT"                       # 自己的服務
    for quoted in ('"kill" 111', 'ki"ll" -9 111'):                    # 引號只影響字怎麼拼，執行的是 kill
        assert verdict(pre(sb, quoted))[0] == "DENY", quoted
    assert verdict(pre(sb, "kill 111 # kill-ok:對方已收工確認過"))[0] == "SILENT"
    audit = (tmp_path / "registry-audit.log").read_text(encoding="utf-8")
    assert "對方已收工確認過" in audit
    tag, msg = verdict(pre(sb, "BASE_URL=http://localhost:8090 python -m pytest tests/e2e/orders"))
    assert tag == "DENY" and "# port-ok:" in msg, msg
    assert verdict(pre(sb, "BASE_URL=http://localhost:8091 python -m pytest tests/e2e/orders"))[0] == "SILENT"
    # 擁有者的 PID 已死 → 不擋
    env_dead = dict(env, QA_SERVICE_REGISTRY_FAKE_ALIVE="")
    r_dead = run_hook("guard-service-registry.js", {"hook_event_name": "PreToolUse", "session_id": sb, "cwd": str(root),
                                                    "tool_name": "Bash", "tool_input": {"command": "kill 111"}}, env_dead)
    assert verdict(r_dead)[0] == "SILENT"


def test_service_registry_old_process_not_registered(tmp_path):
    root = mk_project(tmp_path, {"service_registry": {"enabled": True}})
    env = reg_env(tmp_path, [(8090, 111)], [111], {"111": {"cmdline": "dotnet run", "startedAt": "2020-01-01T00:00:00Z"}})
    r = run_hook("guard-service-registry.js", {"hook_event_name": "PostToolUse", "session_id": "A", "cwd": str(root),
                                               "tool_name": "Bash", "tool_input": {"command": "dotnet run --urls http://localhost:8090"}}, env)
    assert verdict(r)[0] == "SILENT"


@pytest.mark.parametrize("cmd,want", [
    ("cat start.sh", "SILENT"),                        # 讀腳本、看差異、查設定檔不算起服務
    ("git diff start.sh", "SILENT"),
    ("grep 8090 vite.config.ts", "SILENT"),
    ("echo dotnet run --urls http://localhost:8090", "SILENT"),
    ("./start.sh", "NOTE"),                            # 真的執行腳本、起服務照登記
    ("cd app && bash ./start.sh", "NOTE"),
    ("sudo -u qa ./start.sh", "NOTE"),
    ("FOO=1 dotnet run --urls http://localhost:8090", "NOTE"),
    ("nohup python app.py --port 8090 &", "NOTE"),
    ("npx vite --port 8090", "NOTE"),
    ("python -m uvicorn app:app --port 8090", "NOTE"),
])
def test_service_registry_start_judged_from_executable(tmp_path, cmd, want):
    # 起服務的判準從每段指令的執行檔開始比：整條文字裡出現 .sh、vite、dotnet run 不算，
    # 否則近期起、還沒登記的別人服務會被錯登記成本 session 的
    root = mk_project(tmp_path, {"service_registry": {"enabled": True}})
    (root / "start.sh").write_text("dotnet run --urls http://localhost:8090\n", encoding="utf-8")
    (root / "app").mkdir()
    (root / "app" / "start.sh").write_text("dotnet run --urls http://localhost:8090\n", encoding="utf-8")
    env = reg_env(tmp_path, [(8090, 111)], [111], {"111": {"cmdline": "dotnet run", "startedAt": _now_iso()}})
    r = run_hook("guard-service-registry.js", {"hook_event_name": "PostToolUse", "session_id": "A", "cwd": str(root),
                                               "tool_name": "Bash", "tool_input": {"command": cmd}}, env)
    assert verdict(r)[0] == want, (cmd, r.stdout)


def test_service_registry_each_pytest_uses_its_own_env(tmp_path):
    """同一條指令跑兩次 pytest、中間改了網址變數：前一次借用別人服務也要擋（不能只看最後的值）。"""
    root = mk_project(tmp_path, {"service_registry": {"enabled": True, "test_url_envs": ["BASE_URL"]}})
    env = reg_env(tmp_path, [(8090, 111)], [111], {"111": {"cmdline": "dotnet run", "startedAt": _now_iso()}})
    sa, sb = "sessA" + uuid.uuid4().hex[:8], "sessB" + uuid.uuid4().hex[:8]
    r = run_hook("guard-service-registry.js", {"hook_event_name": "PostToolUse", "session_id": sa, "cwd": str(root),
                                               "tool_name": "Bash", "tool_input": {"command": "dotnet run --urls http://localhost:8090"}}, env)
    assert verdict(r)[0] == "NOTE"
    cmd = ("BASE_URL=http://localhost:8090 python -m pytest tests/e2e/a; "
           "BASE_URL=http://localhost:8091 python -m pytest tests/e2e/b")
    tag, msg = verdict(run_hook("guard-service-registry.js", {"hook_event_name": "PreToolUse", "session_id": sb, "cwd": str(root),
                                                              "tool_name": "Bash", "tool_input": {"command": cmd}}, env))
    assert tag == "DENY" and "8090" in msg, msg


# =====================================================================
# #9／#10：跑測試前環境閘——腳本鏈判讀、工具自測豁免
# =====================================================================

def pre_cfg(extra=None):
    cfg = {"pretest": {"alignment": [{"env": "BASE_URL", "required": True}]}}
    cfg["pretest"].update(extra or {})
    return cfg


def pretest(root, command, env=None):
    return run_hook("guard-pretest-env.js", {"cwd": str(root), "tool_name": "Bash",
                                             "tool_input": {"command": command}}, env)


def test_pretest_follows_launcher_script(tmp_path):
    root = mk_project(tmp_path, pre_cfg())
    (root / "run_by_folder.py").write_text(
        "import subprocess, sys\nsubprocess.run([sys.executable, '-m', 'pytest', 'tests/e2e/orders'])\n", encoding="utf-8")
    (root / "notes.py").write_text("print('pytest 只是被提到')\n", encoding="utf-8")
    tag, msg = verdict(pretest(root, "python run_by_folder.py"))
    assert tag == "DENY" and "BASE_URL" in msg, msg
    assert verdict(pretest(root, "python notes.py"))[0] == "SILENT"
    assert verdict(pretest(root, "bash -c 'python run_by_folder.py'"))[0] == "DENY"
    # follow_scripts=false：只認指令字面
    root2 = mk_project(tmp_path, pre_cfg({"follow_scripts": False}), name="p2")
    (root2 / "run_by_folder.py").write_text((root / "run_by_folder.py").read_text(encoding="utf-8"), encoding="utf-8")
    assert verdict(pretest(root2, "python run_by_folder.py"))[0] == "SILENT"


def test_pretest_tools_selftest_exempt(tmp_path):
    root = mk_project(tmp_path, pre_cfg())
    (root / "tests" / "e2e" / "tools").mkdir()
    cmd = "python -m pytest tests/e2e/tools/test_tool.py --confcutdir tests/e2e/tools"
    assert verdict(pretest(root, cmd))[0] == "SILENT"
    assert verdict(pretest(root, "python -m pytest tests/e2e/tools/test_tool.py --noconftest"))[0] == "SILENT"
    assert verdict(pretest(root, "python -m pytest tests/e2e/tools/test_tool.py"))[0] == "DENY"     # 沒截斷 conftest
    assert verdict(pretest(root, "python -m pytest tests/e2e/orders --noconftest"))[0] == "DENY"    # 目標不在豁免目錄
    root2 = mk_project(tmp_path, pre_cfg({"exempt_dirs": []}), name="p2")
    assert verdict(pretest(root2, cmd))[0] == "DENY"


# =====================================================================
# #11／#12／#13：port 反查——防線檔取自 port 上那套服務、process 目錄對應回原始碼樹
# =====================================================================

def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture
def live_server(tmp_path):
    """在暫存目錄的 build-alpha 底下起 http.server，命令列帶 --directory（port 反查用它找到目錄）。"""
    build = tmp_path / "proj" / "out" / "build-alpha"
    build.mkdir(parents=True)
    port = free_port()
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1",
                             "--directory", str(build)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        yield port, build
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def _guard_cfg(port, ffp_extra=None):
    ffp = {"port": port, "source_map": [{"from_regex": "out[\\\\/]build-(\\w+)", "to": "src/$1"}]}
    ffp.update(ffp_extra or {})
    return {"pretest": {"side_effect_guards": [{"name": "收件人收斂", "file": "mail.cfg",
                                                "require_regex": ["^redirect_to\\s*="], "file_from_port": ffp}]}}


def test_pretest_guard_file_from_port_with_source_map(tmp_path, live_server):
    port, build = live_server
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(_guard_cfg(port)), encoding="utf-8")
    (root / "mail.cfg").write_text("redirect_to = dev@example.test\n", encoding="utf-8")      # 專案根那份：防線在
    (root / "src" / "alpha").mkdir(parents=True)
    (root / "src" / "alpha" / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")       # 服務實際那份：防線不在
    tag, msg = verdict(pretest(root, "python -m pytest tests/e2e/orders"))
    assert tag == "DENY" and "收件人收斂" in msg and "port %d" % port in msg, msg
    (root / "src" / "alpha" / "mail.cfg").write_text("redirect_to = dev@example.test\n", encoding="utf-8")
    assert verdict(pretest(root, "python -m pytest tests/e2e/orders"))[0] == "SILENT"


def test_pretest_guard_file_from_port_fallback(tmp_path):
    root = mk_project(tmp_path, _guard_cfg(free_port()))
    (root / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")
    # port 上沒有服務 → 退回專案根那份 → 防線不在 → 擋
    tag, msg = verdict(pretest(root, "python -m pytest tests/e2e/orders"))
    assert tag == "DENY" and "收件人收斂" in msg, msg


def test_pretest_guard_checks_every_pytest_run(tmp_path, live_server):
    """同一條指令跑兩次 pytest、各指不同 port：第二次指到的服務那份防線不在也要擋（不能只查第一次）。"""
    port, build = live_server
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    idle = free_port()
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps(_guard_cfg(idle, {"port_env": "BASE_URL"})), encoding="utf-8")
    (root / "mail.cfg").write_text("redirect_to = dev@example.test\n", encoding="utf-8")      # 沒服務時退回的那份：防線在
    (root / "src" / "alpha").mkdir(parents=True)
    (root / "src" / "alpha" / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")       # 第二次指到的服務那份：防線不在
    first = "BASE_URL=http://localhost:%d python -m pytest tests/e2e/a" % idle
    assert verdict(pretest(root, first))[0] == "SILENT"
    tag, msg = verdict(pretest(root, first + "; BASE_URL=http://localhost:%d python -m pytest tests/e2e/b" % port))
    assert tag == "DENY" and "port %d" % port in msg, msg


def test_pretest_guard_port_env_from_sourced_file_after_cd(tmp_path, live_server):
    """port_env 的值來自 cd 之後 source 的相對環境檔：以 cd 後的目錄找那個檔，查到實際服務那份防線。"""
    port, build = live_server
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(
        json.dumps(_guard_cfg(free_port(), {"port_env": "BASE_URL"})), encoding="utf-8")
    (root / "mail.cfg").write_text("redirect_to = dev@example.test\n", encoding="utf-8")
    (root / "src" / "alpha").mkdir(parents=True)
    (root / "src" / "alpha" / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")
    (root / "tests" / "e2e" / "_env.sh").write_text("export BASE_URL=http://localhost:%d\n" % port, encoding="utf-8")
    tag, msg = verdict(pretest(root, "cd tests/e2e && source _env.sh && python -m pytest orders"))
    assert tag == "DENY" and "port %d" % port in msg, msg


def test_pretest_guard_fallback_all_running_outside_project_only_notes(tmp_path, live_server):
    """被測 port 對不回 → all_running 另驗 fallback_ports 上在跑的服務那份；那份在專案目錄外 → 只提醒不擋。"""
    port, build = live_server
    root = tmp_path / "other"
    (root / "tests" / "e2e").mkdir(parents=True)
    cfg = {"pretest": {"side_effect_guards": [{"name": "收件人收斂", "file": "mail.cfg", "require_regex": ["^redirect_to\\s*="],
                                               "file_from_port": {"port": free_port(), "fallback": "all_running",
                                                                  "fallback_ports": [port]}}]}}
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg), encoding="utf-8")
    (root / "mail.cfg").write_text("redirect_to = dev@example.test\n", encoding="utf-8")
    (build / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")
    tag, msg = verdict(pretest(root, "python -m pytest tests/e2e/orders"))
    assert tag == "NOTE" and "專案目錄外" in msg and "port %d" % port in msg, msg
    # 專案根那份也壞 → 擋（專案內的照擋）
    (root / "mail.cfg").write_text("smtp = real\n", encoding="utf-8")
    assert verdict(pretest(root, "python -m pytest tests/e2e/orders"))[0] == "DENY"


def test_pretest_equals_process_file_with_source_map(tmp_path, live_server):
    port, build = live_server
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    cfg = {"pretest": {"alignment": [{"env": "LOCALE_DIR", "port": port, "equals_process_file": "locale.cfg",
                                      "regex": "^dir\\s*=\\s*(\\S+)",
                                      "source_map": [{"from_regex": "out[\\\\/]build-(\\w+)", "to": "src/$1"}]}]}}
    (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg), encoding="utf-8")
    (root / "src" / "alpha").mkdir(parents=True)
    (root / "src" / "alpha" / "locale.cfg").write_text("dir = zh-TW\n", encoding="utf-8")
    tag, msg = verdict(pretest(root, "LOCALE_DIR=en-US python -m pytest tests/e2e/orders"))
    assert tag == "DENY" and "LOCALE_DIR" in msg, msg
    assert verdict(pretest(root, "LOCALE_DIR=zh-TW python -m pytest tests/e2e/orders"))[0] == "SILENT"


@pytest.mark.skipif(sys.platform != "win32", reason="module_name_like 只在 Windows 查載入模組")
def test_pretest_module_name_like(tmp_path, live_server):
    """#11：命令列看不出目錄時，改查 process 載入的模組路徑（這裡用 http.server 一定會載入的 _socket 模組）。"""
    port, build = live_server
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    (root / "src" / "alpha").mkdir(parents=True)
    (root / "src" / "alpha" / "locale.cfg").write_text("dir = zh-TW\n", encoding="utf-8")

    def cfg(like):
        rule = {"env": "LOCALE_DIR", "port": port, "equals_process_file": "locale.cfg", "regex": "^dir\\s*=\\s*(\\S+)",
                "source_map": [{"from_regex": "/DLLs$", "to": "src/alpha"}]}
        if like:
            rule["module_name_like"] = like
        (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps({"pretest": {"alignment": [rule]}}),
                                                                    encoding="utf-8")
    cfg(None)
    assert verdict(pretest(root, "LOCALE_DIR=en-US python -m pytest tests/e2e/orders"))[0] == "SILENT"
    cfg("_socket*")
    tag, msg = verdict(pretest(root, "LOCALE_DIR=en-US python -m pytest tests/e2e/orders"))
    assert tag == "DENY" and "LOCALE_DIR" in msg, msg
