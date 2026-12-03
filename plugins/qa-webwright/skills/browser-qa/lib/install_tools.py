"""把 plugin 的測試資產工具複製進專案 tests/e2e/tools/，並管理版本（qa-flow.sh scaffold / tools-sync 呼叫）。

用法：
    python install_tools.py install <tests/e2e 目錄>          # scaffold：缺的補上、未改過的更新
    python install_tools.py sync    <tests/e2e 目錄> [--force] # tools-sync
    python install_tools.py status  <tests/e2e 目錄>          # 列出各工具版本與狀態
    python install_tools.py check   <tests/e2e 目錄>          # 只檢查工具落點（tools 不得連到外面）；migrate 預檢用
    python install_tools.py skeleton <tests/e2e 目錄> [<feature_id>] [--no-conftest]
                                                               # scaffold：pytest.ini／helpers／targets／README／conftest 骨架／
                                                               #   <feature>/__init__.py＋page.py／tests/Project_Detail 知識層（缺檔才建）
    python install_tools.py knowledge <專案根>                 # init-knowledge：只建 tests/Project_Detail 知識層骨架（缺檔才建）

每支複製出去的工具第一行帶版本標記：
    # qa-webwright-tool: v<版本> sha256=<本體雜湊> — ...
本體雜湊＝標記行以外內容的 sha256。sync 時重算：
  - 相符（沒被改過）→ 以 plugin 新版覆蓋（寫入一律同目錄 tmp＋os.replace）
  - 不符（專案端改過）→ **警告、不覆蓋**（--force 才覆蓋，且先把舊檔改名備份成 <名>.bak-<日期>，同日再備份遞增 -2、-3…）
  - 同名檔沒有標記（專案自有工具撞名）→ 一律不碰
tests/e2e/qa-webwright.json 永遠不覆寫（只在不存在時從範例建立）。

exit：0＝完成；3＝有檔案因本地修改或撞名而略過（需人處理）；2＝參數錯誤。
"""
import ast
import hashlib
import json
import os
import re
import shutil
import sys
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(HERE)
PLUGIN_DIR = os.path.dirname(os.path.dirname(SKILL_DIR))
SRC_TOOLS = os.path.join(SKILL_DIR, "tools")
TEMPLATES = os.path.join(SKILL_DIR, "templates")
MARK = "# qa-webwright-tool:"


def plugin_version():
    try:
        with open(os.path.join(PLUGIN_DIR, ".claude-plugin", "plugin.json"), encoding="utf-8") as fh:
            return json.load(fh).get("version", "0.0.0")
    except (OSError, ValueError):
        return "0.0.0"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def header_line(version, body):
    return ("%s v%s sha256=%s — 由 qa-flow.sh scaffold/tools-sync 複製。要改行為請改 plugin 本體；"
            "在此改動會被 tools-sync 視為本地修改而不再更新。\n" % (MARK, version, sha(body)))


def parse(path):
    """回傳 (version, recorded_hash, body_bytes)；無標記回 (None, None, 全文)。"""
    with open(path, "rb") as fh:
        data = fh.read()
    # 本體雜湊以 LF 計算：專案以 autocrlf 等方式 checkout 成 CRLF 不算本地修改
    data = data.replace(b"\r\n", b"\n")
    first, sep, rest = data.partition(b"\n")
    line = first.decode("utf-8", "replace")
    if not line.startswith(MARK):
        return None, None, data
    parts = line[len(MARK):].split()
    ver = parts[0][1:] if parts and parts[0].startswith("v") else None
    rec = None
    for p in parts:
        if p.startswith("sha256="):
            rec = p[len("sha256="):]
    return ver, rec, rest


def atomic_write_bytes(path, data):
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    tmp = os.path.join(d, ".%s.tmp-%d" % (os.path.basename(path), os.getpid()))
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


def source_tools():
    return sorted(n for n in os.listdir(SRC_TOOLS) if n.endswith(".py"))


class LinkedToolsDir(Exception):
    """tests/e2e/tools 是連到別處的 symlink／junction。"""


def check_tools_dir(e2e):
    """tools 目錄若是連到 tests/e2e 外的 symlink／junction，寫入會落到外部目錄 → 拒絕。"""
    dst_dir = os.path.join(e2e, "tools")
    if os.path.lexists(dst_dir) and not os.path.islink(dst_dir) and not os.path.isdir(dst_dir):
        # 同名一般檔案：寫入必在安裝階段才失敗，預檢就要擋，免得 migrate 做到一半
        raise LinkedToolsDir("%s 是一般檔案而不是資料夾，拒絕寫入（請先移走或改名）" % dst_dir)
    if os.path.lexists(dst_dir):
        real = os.path.normcase(os.path.realpath(dst_dir))
        want = os.path.normcase(os.path.join(os.path.realpath(e2e), "tools"))
        if real != want:
            raise LinkedToolsDir("%s 是連到 %s 的連結，拒絕寫入（工具只能複製進 tests/e2e/tools 本身）" % (dst_dir, real))


def _deps(name):
    """某支本 plugin 工具 import 了哪些同目錄工具（模組名，含 .py）。

    用 AST 推導：括號多行 `from . import (a,\n b)`、反斜線續行、`import a as b` 都認得，
    文字比對會靜默漏掉這些寫法。"""
    mods = {os.path.splitext(n)[0] for n in source_tools()}
    try:
        with open(os.path.join(SRC_TOOLS, name), encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
    except (OSError, SyntaxError, ValueError):
        return set()   # 讀不到或解析不了：當成沒有同目錄依賴，不讓整個安裝中斷
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if node.level >= 1 and not node.module:
                found.update(a.name for a in node.names)       # from . import a, b
            elif node.module:
                found.add(node.module.split(".")[0])            # from a import x／from .a import x
        elif isinstance(node, ast.Import):
            found.update(a.name.split(".")[0] for a in node.names)
    return {m + ".py" for m in found if m in mods and m + ".py" != name}


def _blocked_by_collision(dst_dir):
    """回 {工具名: 撞名的根源檔集合}：依賴（含遞移）落在專案自有同名檔上的本 plugin 工具。

    值是「真正撞名的那幾支專案自有檔」，不是中間那層因此沒裝的本 plugin 工具——
    訊息要指出使用者該去看哪個檔。"""
    collided = set()
    for name in source_tools():
        dst = os.path.join(dst_dir, name)
        if os.path.isdir(dst) or (os.path.exists(dst) and parse(dst)[0] is None):
            collided.add(name)
    deps = {n: _deps(n) for n in source_tools()}
    blocked = {}
    changed = True
    while changed:
        changed = False
        for n, ds in deps.items():
            if n in collided:
                continue
            roots = set()
            for d in ds:
                if d in collided:
                    roots.add(d)
                elif d in blocked:
                    roots |= blocked[d]
            if roots and blocked.get(n) != roots:
                blocked[n] = roots
                changed = True
    return blocked


def sync(e2e, force=False, quiet=False):
    version = plugin_version()
    dst_dir = os.path.join(e2e, "tools")
    check_tools_dir(e2e)
    os.makedirs(dst_dir, exist_ok=True)
    added, updated, same, skipped = [], [], [], []
    blocked = _blocked_by_collision(dst_dir)
    for name in source_tools():
        if name in blocked:
            roots = "、".join(sorted(blocked[name]))
            dst = os.path.join(dst_dir, name)
            if os.path.exists(dst) and parse(dst)[0] is not None:
                skipped.append((name, "它（直接或間接）依賴的 %s 現在是專案自有同名檔，不更新；"
                                      "已安裝的這支舊版仍在原處、import 時會拿到專案那支而介面對不上——"
                                      "請移除本檔，或把專案的同名檔改名" % roots))
            else:
                skipped.append((name, "它（直接或間接）依賴的 %s 是專案自有同名檔（沒有 qa-webwright 版本標記），"
                                      "本工具 import 會拿到那支、介面對不上，不裝" % roots))
            continue
        with open(os.path.join(SRC_TOOLS, name), "rb") as fh:
            body = fh.read().replace(b"\r\n", b"\n")
        new = header_line(version, body).encode("utf-8") + body
        dst = os.path.join(dst_dir, name)
        if os.path.isdir(dst):
            skipped.append((name, "tools/ 底下有同名的資料夾，不碰"))
            continue
        if not os.path.exists(dst):
            atomic_write_bytes(dst, new)
            added.append(name)
            continue
        ver, rec, cur_body = parse(dst)
        if ver is None:
            skipped.append((name, "同名檔沒有 qa-webwright 版本標記（專案自有檔？），不碰"))
            continue
        modified = (rec != sha(cur_body))
        if modified and not force:
            skipped.append((name, "本地修改過（本體雜湊與標記不符），不覆蓋；確認後可 tools-sync --force"))
            continue
        if not modified and cur_body == body and ver == version:
            same.append(name)
            continue
        if modified and force:
            # 同日多次強制更新：備份檔名遞增（-2、-3…），不得覆蓋先前的備份
            bak = "%s.bak-%s" % (dst, date.today().isoformat())
            n = 1
            while os.path.exists(bak):
                n += 1
                bak = "%s.bak-%s-%d" % (dst, date.today().isoformat(), n)
            os.replace(dst, bak)
        atomic_write_bytes(dst, new)
        updated.append("%s（v%s → v%s）" % (name, ver, version))
    if not quiet:
        print("[tools-sync] plugin 版本 v%s → %s" % (version, dst_dir))
        for n in added:
            print("  + 新增 %s" % n)
        for n in updated:
            print("  ~ 更新 %s" % n)
        if same:
            print("  = 已是最新：%d 支" % len(same))
        for n, why in skipped:
            print("  ⚠️ 略過 %s：%s" % (n, why))
    return added, updated, same, skipped


def ensure_config(e2e):
    dst = os.path.join(e2e, "qa-webwright.json")
    if os.path.exists(dst):
        print("[scaffold] 已存在，不覆寫：%s" % dst)
        return False
    with open(os.path.join(TEMPLATES, "qa-webwright.example.json"), "rb") as fh:
        atomic_write_bytes(dst, fh.read().replace(b"\r\n", b"\n"))
    print("[scaffold] 已建立參數檔：%s（請依專案改 biz_tables / ports / residue / external_system_keywords）" % dst)
    return True


# ---------------------------------------------------------------------------
# 骨架（scaffold 建；一律「缺檔才建、既有檔不覆寫」）
#   tests/e2e/pytest.ini、helpers/*.py、targets/localhost.toml、README.md、conftest.py（骨架＋掛點）、
#   <feature>/__init__.py＋page.py；tests/Project_Detail/ 知識層（init-knowledge）
# 骨架檔建好後就是專案的檔：之後不同步、不比對版本（與 tools/ 不同）。
# ---------------------------------------------------------------------------
SKELETON_SIG = "qa-flow.sh scaffold 骨架"          # 骨架 helper 的辨識字樣：conftest 骨架只接自己認得的 helpers
CONFTEST_HELPERS = ("env.py", "identity.py", "api.py", "i18n.py", "console_gate.py")
BASE_MARKERS = [
    ("P0", "上線必測核心功能"), ("P1", "大版本更新加測"), ("P2", "完整回歸測試"),
]
REQUIRED_MARKERS = ["P0", "P1", "P2", "needs_db", "requires_capability", "expect_console_errors"]
PY_NAMING = {"python_files": "test_*.py", "python_classes": "Test*", "python_functions": "test_*"}
KNOWLEDGE_FILES = ("PROJECT.md", "CHANGELOG.md", "environment.md", "test-pitfalls.md",
                   "ui-operation-rules.md", "test-design-knowledge.md")


def _read_template(*parts):
    with open(os.path.join(TEMPLATES, *parts), "rb") as fh:
        return fh.read().replace(b"\r\n", b"\n").decode("utf-8")


class LinkedTarget(SystemExit):
    """要寫入的位置經 symlink／junction 解析後落在指定目錄外。"""


def _check_under(path, under):
    """path 實際解析後（沿途的 symlink／junction 都展開）必須仍在 under 底下，否則拒絕寫入。"""
    real = os.path.normcase(os.path.realpath(os.path.dirname(path)))
    base = os.path.normcase(os.path.realpath(under))
    if real != base and not real.startswith(base.rstrip(os.sep) + os.sep):
        raise LinkedTarget("ERROR: %s 所在資料夾是連到 %s 的連結，拒絕寫入（骨架只寫進 %s 本身）"
                           % (path, real, under))


def _write_new(path, text, created, kept, under):
    """缺檔才寫（LF、UTF-8）；已存在記進 kept。回傳是否寫入。
    under：寫入邊界——任何一層資料夾是連到外面的連結，就不寫（不只 tools，feature／helpers／targets 同理）。"""
    if os.path.lexists(path):
        kept.append(path)
        return False
    _check_under(path, under)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    # 獨占建立：檢查之後才出現的檔（另一個 scaffold 或使用者剛寫的）不得被覆寫
    try:
        fh = open(path, "xb")
    except FileExistsError:
        kept.append(path)
        return False
    # 寫到一半失敗（磁碟滿、權限）：刪掉自己剛建的半截檔，否則重跑時會被當成「已存在」而永遠不補
    try:
        with fh:
            fh.write(text.encode("utf-8"))
    except BaseException:
        try:
            os.remove(path)
        except OSError:
            pass
        raise
    created.append(path)
    return True


def _smoke_markers(workspace):
    """SMOKE.json 的 levels 篩選式裡出現的 marker 名（去掉 and／or／not 與括號）。"""
    path = os.path.join(workspace, "tests", "Project_Detail", "SMOKE.json")
    try:
        with open(path, encoding="utf-8-sig") as fh:
            levels = json.load(fh).get("levels") or {}
    except (OSError, ValueError, AttributeError):
        return []
    out = []
    for expr in levels.values() if isinstance(levels, dict) else []:
        for tok in str(expr).replace("(", " ").replace(")", " ").split():
            if tok not in ("and", "or", "not") and tok.isidentifier() and tok not in out:
                out.append(tok)
    return out


def _root_pytest_config(workspace):
    """專案根已有 pytest 設定時回該檔名（在 tests/e2e 另建 pytest.ini 會蓋掉它在 tests/e2e 底下的效力）。"""
    checks = (("pytest.ini", None), ("pyproject.toml", "[tool.pytest.ini_options]"),
              ("tox.ini", "[pytest]"), ("setup.cfg", "[tool:pytest]"))
    for name, needle in checks:
        p = os.path.join(workspace, name)
        if not os.path.isfile(p):
            continue
        if needle is None:
            return name
        with open(p, encoding="utf-8", errors="replace") as fh:
            if needle in fh.read():
                return name
    return None


def _ini_markers(text):
    names, in_markers = set(), False
    for line in text.splitlines():
        if re.match(r"^\s*markers\s*=", line):
            in_markers = True
            rest = line.split("=", 1)[1].strip()
            if rest:
                names.add(rest.split(":")[0].split("(")[0].strip())
            continue
        if in_markers:
            if line[:1] in (" ", "\t") and line.strip():
                names.add(line.strip().split(":")[0].split("(")[0].strip())
            elif line.strip():
                in_markers = False
    return names


def ensure_pytest_ini(e2e, workspace, created, kept, notes):
    path = os.path.join(e2e, "pytest.ini")
    extra = [m for m in _smoke_markers(workspace) if m not in REQUIRED_MARKERS]
    if not os.path.exists(path):
        root_cfg = _root_pytest_config(workspace)
        if root_cfg:
            notes.append("專案根已有 pytest 設定（%s），不另建 tests/e2e/pytest.ini（會蓋掉它在 tests/e2e 底下的效力）；"
                         "請確認該檔註冊了 markers：%s，且 python_files = test_*.py" % (root_cfg, "、".join(REQUIRED_MARKERS + extra)))
            return
        text = _read_template("pytest.example.ini")
        if extra:
            text = text.rstrip("\n") + "\n" + "".join("    %s: SMOKE.json levels 用到的等級\n" % m for m in extra)
        _write_new(path, text, created, kept, e2e)
        return
    kept.append(path)
    with open(path, encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    missing = [m for m in REQUIRED_MARKERS + extra if m not in _ini_markers(text)]
    if missing:
        notes.append("既有 %s 沒註冊 markers：%s（smoke 等級與站台能力標記會變成未註冊標記；--strict-markers 時直接失敗）"
                     % (path, "、".join(missing)))
    for key, want in PY_NAMING.items():
        m = re.search(r"^\s*%s\s*=\s*(.+)$" % key, text, re.M)
        if not m or m.group(1).strip() != want:
            notes.append("既有 %s 的 %s 不是 %s（三層登記只認 test_*.py 的模組層 test_ 函式，其他命名會漏出漂移稽核）"
                         % (path, key, want))


def _camel(feature_id):
    name = "".join(p[:1].upper() + p[1:] for p in re.split(r"[_\W]+", feature_id) if p) + "Page"
    # 類別名不能以數字開頭（feature 名稱可以是 2fa、123 這類）
    return "Feature" + name if name[:1].isdigit() else name


def _module_collides(name):
    """資料夾名若與已安裝的頂層模組同名，加 __init__.py 會讓它遮蔽那個模組（tests/e2e 在 sys.path 最前面）。"""
    names = getattr(sys, "stdlib_module_names", ())
    if name in names or name in sys.builtin_module_names:
        return True
    try:
        import importlib.util
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return True


def check_feature_id(feature_id):
    """直接呼叫本工具時的 feature 名稱判準：不能把檔案寫到 tests/e2e 外，也不能含 . 或 -——
    資料夾會建成套件（__init__.py），名稱有 . 時 pytest 會把它拆成兩層套件，有 - 時不是合法的套件名，
    骨架測試的 Page Object 相對匯入都會失敗（qa-flow.sh 先把 . 與 - 換成 _ 再呼叫本工具，結果與這裡一致）。"""
    if not re.match(r"^[A-Za-z0-9_]*[A-Za-z0-9][A-Za-z0-9_]*$", feature_id or ""):
        raise SystemExit("ERROR: feature 只能含 英數字 / _、且至少一個英數字（不得含 .、- 或路徑；"
                         "qa-flow.sh scaffold 會自動換成 _；只有底線時 Page Object 類別名是空的）：%s" % feature_id)


def ensure_feature(e2e, feature_id, created, kept, notes):
    check_feature_id(feature_id)
    fdir = os.path.join(e2e, feature_id)
    if os.path.isdir(fdir) and any(n.endswith(".py") for n in os.listdir(fdir)):
        notes.append("%s 已有 .py 檔，不補 __init__.py／page.py（加 __init__.py 會改變既有測試的 import 名稱）" % fdir)
        return
    if _module_collides(feature_id):
        notes.append("資料夾名 %s 與已安裝的 Python 模組同名：不建 __init__.py／page.py（會遮蔽該模組）；"
                     "Page Object 請另取不撞名的資料夾" % feature_id)
        return
    cls = _camel(feature_id)
    for tpl, name in (("page.example.py", "page.py"), ("__init__.example.py", "__init__.py")):
        text = _read_template("feature", tpl).replace("__FEATURE__", feature_id).replace("__CLASS__", cls)
        _write_new(os.path.join(fdir, name), text, created, kept, e2e)


def skeleton_helpers_ok(e2e):
    """conftest 骨架 import 的 helpers 都是骨架版（或還不存在）才接全套 fixtures；專案自有同名 helper → 只放掛點。"""
    for name in CONFTEST_HELPERS:
        p = os.path.join(e2e, "helpers", name)
        if not os.path.exists(p):
            return False
        with open(p, encoding="utf-8", errors="replace") as fh:
            if SKELETON_SIG not in fh.read():
                return False
    return True


def ensure_conftest(e2e, created, kept, notes):
    path = os.path.join(e2e, "conftest.py")
    snippet = _read_template("conftest_snippet.py")
    if os.path.exists(path):
        kept.append(path)
        return
    if skeleton_helpers_ok(e2e):
        text = _read_template("conftest.example.py").rstrip("\n") + "\n\n\n" + snippet
    else:
        notes.append("tests/e2e/helpers/ 有專案自有的同名 helper，conftest.py 只放 qa-webwright 掛點；"
                     "共用 fixtures 骨架見 %s，依專案 helper 改寫後再貼" % os.path.join(TEMPLATES, "conftest.example.py"))
        text = snippet
    _write_new(path, text, created, kept, e2e)


def skeleton(e2e, feature_id, with_conftest=True):
    if feature_id:
        check_feature_id(feature_id)   # 先驗再建：不合法就一個檔都不寫
    workspace = os.path.dirname(os.path.dirname(e2e))
    created, kept, notes = [], [], []
    ensure_pytest_ini(e2e, workspace, created, kept, notes)
    hdir = os.path.join(TEMPLATES, "helpers")
    for name in sorted(os.listdir(hdir)):
        if name.endswith(".py"):
            _write_new(os.path.join(e2e, "helpers", name), _read_template("helpers", name), created, kept, e2e)
    tdir = os.path.join(e2e, "targets")
    if os.path.isdir(tdir) and any(n.endswith(".toml") for n in os.listdir(tdir)) \
            and not os.path.exists(os.path.join(tdir, "localhost.toml")):
        notes.append("targets/ 已有站台設定但沒有 localhost.toml：helpers/env.py 預設站台是 localhost，請補一份或設 QA_TARGET")
    else:
        _write_new(os.path.join(tdir, "localhost.toml"), _read_template("targets", "localhost.example.toml"), created, kept, e2e)
    _write_new(os.path.join(e2e, "README.md"), _read_template("README.e2e.example.md"), created, kept, e2e)
    if with_conftest:
        ensure_conftest(e2e, created, kept, notes)
    if feature_id:
        ensure_feature(e2e, feature_id, created, kept, notes)
    knowledge(workspace, created, kept, notes)
    return created, kept, notes


def knowledge(workspace, created, kept, notes):
    kdir = os.path.join(workspace, "tests", "Project_Detail")
    if os.path.exists(os.path.join(kdir, "PROJECT.md")):
        notes.append("已有 %s：專案自有知識層，不補骨架檔" % os.path.join(kdir, "PROJECT.md"))
        return
    for name in KNOWLEDGE_FILES:
        text = _read_template("Project_Detail", name[:-3] + ".example.md").replace("<建立日期>", date.today().isoformat())
        _write_new(os.path.join(kdir, name), text, created, kept, workspace)


def _print_skeleton(tag, root, created, kept, notes):
    rel = lambda p: os.path.relpath(p, root).replace(os.sep, "/")  # noqa: E731
    for p in created:
        print("[%s] 已建立：%s" % (tag, rel(p)))
    if kept:
        print("[%s] 已存在、不覆寫：%d 個（%s）" % (tag, len(kept), "、".join(rel(p) for p in kept[:8]) + ("…" if len(kept) > 8 else "")))
    for n in notes:
        print("[%s] ⚠️ %s" % (tag, n))
    if any(p.endswith(("environment.md", "localhost.toml", "identity.py", "db.py")) for p in created):
        print("[%s] ACTION-REQUIRED: fill-env —— 骨架標 <待填>／【待填】的值（前後端網址與 port、DB 連線、測試 token 來源、業務碼）"
              "要從 repo 推回後填進 tests/e2e/targets/localhost.toml、qa-webwright.json 的 db／api 段、helpers/identity.py，"
              "出處寫進 tests/Project_Detail/environment.md" % tag)


def status(e2e):
    version = plugin_version()
    dst_dir = os.path.join(e2e, "tools")
    blocked = _blocked_by_collision(dst_dir) if os.path.isdir(dst_dir) else {}
    for name in source_tools():
        dst = os.path.join(dst_dir, name)
        if name in blocked:
            state = "已安裝但" if os.path.exists(dst) and parse(dst)[0] is not None else ""
            print("  %-26s %s撞名受阻（依賴的 %s 是專案自有同名檔）" % (name, state, "、".join(sorted(blocked[name]))))
            continue
        if os.path.isdir(dst):
            print("  %-26s 同名資料夾（不是工具檔）" % name)
            continue
        if not os.path.exists(dst):
            print("  %-26s 未安裝" % name)
            continue
        ver, rec, body = parse(dst)
        if ver is None:
            print("  %-26s 無版本標記（專案自有檔）" % name)
        else:
            # 「最新」要版號與內容都跟 plugin 本體一致：同版號但內容不同（例如發版前先裝過）也算可更新
            with open(os.path.join(SRC_TOOLS, name), "rb") as fh:
                src_body = fh.read().replace(b"\r\n", b"\n")
            state = "本地修改" if rec != sha(body) else ("最新" if ver == version and body == src_body else "可更新")
            print("  %-26s v%s（%s）" % (name, ver, state))


def main(argv):
    if len(argv) < 3 or argv[1] not in ("install", "sync", "status", "check", "skeleton", "knowledge"):
        print(__doc__)
        return 2
    cmd, e2e = argv[1], os.path.abspath(argv[2])
    force = "--force" in argv[3:]
    if cmd == "knowledge":              # 這裡的參數是專案根，不是 tests/e2e
        created, kept, notes = [], [], []
        knowledge(e2e, created, kept, notes)
        _print_skeleton("init-knowledge", e2e, created, kept, notes)
        return 0
    if cmd == "skeleton":
        rest = [a for a in argv[3:] if not a.startswith("--")]
        created, kept, notes = skeleton(e2e, rest[0] if rest else "", with_conftest="--no-conftest" not in argv[3:])
        _print_skeleton("scaffold", os.path.dirname(os.path.dirname(e2e)), created, kept, notes)
        return 0
    if cmd == "status":
        status(e2e)
        return 0
    try:
        check_tools_dir(e2e)
    except LinkedToolsDir as exc:
        print("[tools-sync] 錯誤：%s" % exc)
        return 2
    if cmd == "check":
        return 0                        # 只做落點預檢（migrate 在改寫任何檔之前先跑）
    if cmd == "install":
        ensure_config(e2e)
    _a, _u, _s, skipped = sync(e2e, force=force)
    return 3 if skipped else 0


if __name__ == "__main__":
    for _s in (sys.stdout, sys.stderr):
        if hasattr(_s, "reconfigure"):
            try:
                _s.reconfigure(encoding="utf-8")
            except (ValueError, OSError):
                pass
    sys.exit(main(sys.argv))
